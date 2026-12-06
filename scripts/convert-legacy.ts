/**
 * One-off converter: legacy/moves/<game>.js -> games/<game>.yaml (a first draft for hand review).
 *
 *   npx tsx scripts/convert-legacy.ts dungeon-world [--force]
 *
 * Prints a review report: text that still mentions v1 "!commands", moves that weren't in any
 * menu, and v1 handlers that need a feature module. Never overwrites a reviewed file unless
 * --force is passed.
 */
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import Module, { createRequire } from 'node:module';
import path from 'node:path';
import { Document, isMap, isScalar, isSeq, visit } from 'yaml';

const root = path.resolve(import.meta.dirname, '..');
const SMALL_WORDS = new Set([
  'a',
  'an',
  'and',
  'as',
  'at',
  'by',
  'for',
  'in',
  'into',
  'of',
  'on',
  'or',
  'the',
  'to',
  'with',
]);

const [gameId] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
if (!gameId) throw new Error('usage: convert-legacy.ts <game-id> [--force]');
const outFile = path.join(root, 'games', `${gameId}.yaml`);
if (existsSync(outFile) && !process.argv.includes('--force')) {
  throw new Error(`${outFile} exists (it may have been hand-edited). Pass --force to overwrite.`);
}

// Loading a v1 moves file pulls in functions/*.js, general.js and mungu.js, which connect to
// MongoDB. Replace them with proxies that record which handler a move used.
type Handler = { __fn: string };
const moduleWithLoad = Module as unknown as { _load: (request: string, ...rest: unknown[]) => unknown };
const realLoad = moduleWithLoad._load;
moduleWithLoad._load = function (request, ...rest) {
  if (/functions|general|mungu/.test(request)) return new Proxy({}, { get: (_, k) => ({ __fn: String(k) }) });
  return realLoad.call(this, request, ...rest);
};
type LegacyMove = {
  key: string | string[];
  name?: unknown;
  text?: string;
  stat?: string;
  success?: string;
  mixed?: string;
  fail?: string;
  greatSuccess?: string;
  method?: Handler | (() => string);
  stats?: Record<string, [string, unknown]>;
};
const legacy = createRequire(import.meta.url)(path.join(root, 'legacy/moves', `${gameId}.js`)) as Record<
  string,
  LegacyMove
>;

/** v1 handlers that are bot UI rather than game content; their entries are dropped. */
const UI_HANDLERS = new Set([
  'xdyRoll',
  'shift',
  'setStats',
  'setPrefix',
  'setGame',
  'newCharacter',
  'characterSheet',
  'newCustomMove',
  'moveList',
  'customMove',
  'deleteMove',
  'gear',
  'notes',
]);
const UI_ENTRIES = new Set(['menu', 'abilities', 'noCharacter', 'customMenu']);

const report: string[] = [];
const handlerOf = (m: LegacyMove) => (m.method && typeof m.method === 'object' ? m.method.__fn : undefined);
const keysOf = (m: LegacyMove) => (Array.isArray(m.key) ? m.key : [m.key]);

// Menus ("BASIC MOVES LIST:\n - HACK AND SLASH: !hack ...") become categories.
const categories: { id: string; name: string }[] = [];
const categoryOfCommand = new Map<string, string>();
const menuEntries = new Set<string>();
for (const [prop, m] of Object.entries(legacy)) {
  if (UI_ENTRIES.has(prop) || handlerOf(m) || !m.text) continue;
  const lines = m.text.split('\n');
  const commands = lines.flatMap((l) => [...l.matchAll(/^\s*-\s*[^:]+:\s*!(\w+)/g)].map((x) => x[1]!.toLowerCase()));
  if (commands.length < 3) continue;
  const name = titleCase(lines[0]!.replace(/(LIST)?:?\s*$/i, '').trim());
  const id = slugify(name.replace(/\bmoves?\b/i, '')) || slugify(prop);
  categories.push({ id, name });
  commands.forEach((c) => categoryOfCommand.has(c) || categoryOfCommand.set(c, id));
  menuEntries.add(prop);
}

const statDefs = Object.entries(legacy.abilities?.stats ?? {});
const rolledStats = new Set(
  Object.values(legacy).flatMap((m) => (m.stat && !['num', 'stat', 'faction', ''].includes(m.stat) ? [m.stat] : [])),
);
const stats = statDefs.flatMap(([KEY, [id, def]]) => {
  if (KEY === 'NAME') return [];
  if (typeof def === 'number') {
    if (KEY === 'LVL') return [{ id, label: 'Level', type: 'counter', default: def, min: 1 }];
    return [{ id, label: KEY, type: rolledStats.has(id) ? 'modifier' : 'counter', ...(def ? { default: def } : {}) }];
  }
  const track = typeof def === 'string' && def.match(/^(\d+)\s*\/\s*(\d+)$/);
  if (track) return [{ id, label: KEY, type: 'track', max: Number(track[2]) }];
  const dice = typeof def === 'string' ? def.match(/d\d+/g) : null;
  if (dice) return [{ id, label: KEY, type: 'die', choices: dice }];
  report.push(`stat ${KEY} (default ${JSON.stringify(def)}) needs a feature module or a hand-written definition`);
  return [];
});

const features = new Set<string>();
const moves = Object.entries(legacy).flatMap(([prop, m]) => {
  const handler = handlerOf(m);
  if (UI_ENTRIES.has(prop) || menuEntries.has(prop) || (handler && UI_HANDLERS.has(handler)) || !m.text) return [];
  const id = slugify(prop.replace(/([a-z])([A-Z])/g, '$1-$2').replace(/([A-Z])([A-Z][a-z])/g, '$1-$2'));
  const keys = keysOf(m).map((k) => k.toLowerCase());
  const category = keys.map((k) => categoryOfCommand.get(k)).find(Boolean) ?? 'other';
  if (category === 'other') report.push(`move "${id}" wasn't listed in any menu; put in category "other"`);

  const move: Record<string, unknown> = {
    id,
    name:
      (typeof m.name === 'string' && m.name.trim() && titleCase(m.name.trim())) ||
      headingName(m.text) ||
      titleCase(id.replace(/-/g, ' ')),
    ...(keys.some((k) => k !== id) ? { aliases: keys.filter((k) => k !== id) } : {}),
    category,
    text: clean(m.text),
  };
  if (handler === 'moveRoll') {
    move.roll =
      m.stat === 'num' || !m.stat
        ? 'plain'
        : m.stat === 'stat'
          ? 'choose'
          : m.stat === 'faction'
            ? { choose: 'faction' }
            : m.stat;
    move.outcomes = {
      ...(m.greatSuccess ? { critical: clean(m.greatSuccess) } : {}),
      hit: clean(m.success ?? ''),
      partial: clean(m.mixed ?? ''),
      miss: clean(m.fail ?? ''),
    };
  } else if (handler === 'damage') {
    move.roll = { dice: 'dam' };
  } else if (handler) {
    features.add(handler);
    report.push(`move "${id}" used v1 handler ${handler}(); kept as a text move until its feature module exists`);
  }
  const mentions = JSON.stringify(move).match(/!\w+/g);
  if (mentions) report.push(`move "${id}" mentions v1 commands: ${[...new Set(mentions)].join(' ')}`);
  return [move];
});
if (moves.some((m) => m.category === 'other') && !categories.some((c) => c.id === 'other')) {
  categories.push({ id: 'other', name: 'Other Moves' });
}

const game = {
  id: gameId,
  name: titleCase(gameId.replace(/-/g, ' ')),
  ...(gameId === 'uncharted-worlds' ? { critical: 'always' } : {}),
  ...(features.size ? { features: [...features] } : {}),
  stats,
  categories,
  moves,
};
const doc = new Document(game);
// Short lists and flat stat/category entries read best inline; a blank line separates moves.
visit(doc, {
  Seq(_, node) {
    if (node.items.every(isScalar)) node.flow = true;
  },
  Map(_, node) {
    if (
      node.items.every((p) => isScalar(p.value) || (isSeq(p.value) && p.value.flow) || isMap(p.value)) &&
      node.items.every((p) => !(isScalar(p.value) && String(p.value.value).length > 40)) &&
      !node.items.some((p) => isScalar(p.key) && p.key.value === 'moves')
    )
      node.flow = node.items.length <= 6 && !node.items.some((p) => isMap(p.value));
  },
});
const movesNode = doc.get('moves', true);
if (isSeq(movesNode)) movesNode.items.forEach((item, i) => i > 0 && isMap(item) && (item.spaceBefore = true));
const header =
  `# ${game.name}: converted from legacy/moves/${gameId}.js by scripts/convert-legacy.ts.\n` +
  `# Schema: schema/game.schema.ts. Check with: npm run build:games\n`;
await writeFile(outFile, header + doc.toString({ lineWidth: 0, blockQuote: 'literal' }));
console.log(
  `Wrote games/${gameId}.yaml: ${stats.length} stats, ${categories.length} categories, ${moves.length} moves`,
);
if (report.length) console.log(`\nReview:\n${report.map((r) => `  • ${r}`).join('\n')}`);

/** Undo v1's string-continuation artifacts: drop the "NAME: !cmd" heading, fix spacing. */
function clean(s: string): string {
  const lines = s.split('\n');
  if (/^[^a-z]*:\s*!\w+/.test(lines[0] ?? '')) lines.shift();
  return lines
    .map((l) =>
      l
        .replace(/^ (?=\S)/, '')
        .replace(/(\S) {2,}(?=\S)/g, '$1 ')
        .trimEnd(),
    )
    .join('\n')
    .trim();
}

function headingName(s: string): string | undefined {
  const m = s.match(/^([^:\n]+):\s*!\w+/);
  return m ? titleCase(m[1]!.trim()) : undefined;
}

function titleCase(s: string): string {
  return s
    .toLowerCase()
    .replace(/(^|[\s(-])([a-z]+)/g, (_, p: string, w: string) =>
      p !== '' && SMALL_WORDS.has(w) ? p + w : p + w[0]!.toUpperCase() + w.slice(1),
    );
}

function slugify(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}
