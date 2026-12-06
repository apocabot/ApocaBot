/**
 * Dice expressions for /roll and rolled moves.
 *
 * Grammar (case-insensitive; spaces allowed between terms and after signs):
 *   expr  := term (("+" | "-") term)*      first term may also carry a sign
 *   term  := [count] "d" sides | integer | stat
 * Examples: "", "+1", "1d8+2", "2d6-1+1d4", "1d10 -1 +str +1d4", "d20".
 * An expression with no dice term rolls 2d6 (the PbtA default).
 */

import { UserError } from '../errors.js';

export type Sign = 1 | -1;

export type Term =
  | { kind: 'dice'; sign: Sign; count: number; sides: number }
  /** label: shown in the breakdown, e.g. "Hx with Lucky" or "Afraid". */
  | { kind: 'mod'; sign: Sign; value: number; label?: string }
  | { kind: 'stat'; sign: Sign; name: string };

export const LIMITS = { maxCount: 200, maxSides: 2000, maxTerms: 20 } as const;

export class RollError extends UserError {}

// Whitespace may separate a sign from its term or terms from each other, but never splits a
// number: "2d6 1" is an error (missing sign), not "2d61".
const TERM_PATTERN = /\s*([+-]?)\s*(?:(\d*)d(\d+)(?![a-z\d])|(\d+)(?![a-z\d])|([a-z][a-z0-9_]*))/iy;

export function parseRoll(input: string): Term[] {
  // A fresh sticky regex per call: lastIndex is state, and module-level state is shared by requests.
  const TERM_RE = new RegExp(TERM_PATTERN);
  const src = input.trimEnd();
  const terms: Term[] = [];
  let pos = 0;
  while (pos < src.length) {
    TERM_RE.lastIndex = pos;
    const m = TERM_RE.exec(src);
    if (!m) throw new RollError(`I couldn't read \`${src.slice(pos).trim()}\`.`);
    const [whole, signText, countText, sidesText, modText, statText] = m;
    const shown = whole.replace(/\s+/g, '');
    if (terms.length > 0 && !signText) {
      throw new RollError(`Put a + or - before \`${shown}\`.`);
    }
    const sign: Sign = signText === '-' ? -1 : 1;
    if (sidesText !== undefined) {
      const count = countText ? Number(countText) : 1;
      const sides = Number(sidesText);
      if (count < 1 || sides < 1) throw new RollError(`\`${shown}\` needs at least one die with at least one side.`);
      if (count > LIMITS.maxCount || sides > LIMITS.maxSides) {
        throw new RollError(`The biggest roll I can make is ${LIMITS.maxCount}d${LIMITS.maxSides}.`);
      }
      terms.push({ kind: 'dice', sign, count, sides });
    } else if (modText !== undefined) {
      terms.push({ kind: 'mod', sign, value: Number(modText) });
    } else {
      terms.push({ kind: 'stat', sign, name: statText!.toLowerCase() });
    }
    if (terms.length > LIMITS.maxTerms) throw new RollError(`That's more than ${LIMITS.maxTerms} terms.`);
    pos += whole.length;
  }
  return terms;
}

/** Adds the default 2d6 when the expression has no dice of its own. */
export function withDefaultDice(terms: Term[]): Term[] {
  return terms.some((t) => t.kind === 'dice') ? terms : [{ kind: 'dice', sign: 1, count: 2, sides: 6 }, ...terms];
}

export interface Rng {
  /** Uniform integer in 1..sides. */
  die(sides: number): number;
}

/** Unbiased dice from the Web Crypto RNG (rejection sampling). */
export const cryptoRng: Rng = {
  die(sides) {
    const limit = Math.floor(0x1_0000_0000 / sides) * sides;
    const buf = new Uint32Array(1);
    do crypto.getRandomValues(buf);
    while (buf[0]! >= limit);
    return (buf[0]! % sides) + 1;
  },
};

/** A stat's value: a number, or a die size such as "d8" (rolled when used). */
export type StatLookup = (name: string) => number | string | undefined;

export type EvaluatedTerm =
  | { kind: 'dice'; sign: Sign; count: number; sides: number; rolls: number[]; subtotal: number }
  | { kind: 'mod'; sign: Sign; value: number; label?: string; subtotal: number }
  | { kind: 'stat'; sign: Sign; name: string; value: number; die?: { sides: number; roll: number }; subtotal: number };

export type Outcome = 'hit' | 'partial' | 'miss';

export interface RollResult {
  terms: EvaluatedTerm[];
  total: number;
  /** Set when the roll is a PbtA move roll: exactly 2d6 plus modifiers/stats. */
  outcome?: Outcome;
}

export function evaluateRoll(terms: Term[], rng: Rng, stats: StatLookup): RollResult {
  const evaluated: EvaluatedTerm[] = terms.map((t) => {
    switch (t.kind) {
      case 'dice': {
        const rolls = Array.from({ length: t.count }, () => rng.die(t.sides));
        return { ...t, rolls, subtotal: t.sign * rolls.reduce((a, b) => a + b, 0) };
      }
      case 'mod':
        return { ...t, subtotal: t.sign * t.value };
      case 'stat': {
        const value = stats(t.name);
        if (value === undefined) throw new RollError(`Unknown stat \`${t.name}\`.`);
        if (typeof value === 'number') return { ...t, value, subtotal: t.sign * value };
        const die = /^d(\d+)$/.exec(value);
        if (!die) throw new RollError(`\`${t.name}\` isn't set to a number or a die yet.`);
        const sides = Number(die[1]);
        const roll = rng.die(sides);
        return { ...t, value: roll, die: { sides, roll }, subtotal: t.sign * roll };
      }
    }
  });
  const total = evaluated.reduce((sum, t) => sum + t.subtotal, 0);
  const dice = evaluated.filter((t) => t.kind === 'dice');
  const isMoveRoll = dice.length === 1 && dice[0]!.sign === 1 && dice[0]!.count === 2 && dice[0]!.sides === 6;
  return isMoveRoll ? { terms: evaluated, total, outcome: outcomeFor(total) } : { terms: evaluated, total };
}

export function outcomeFor(total: number): Outcome {
  return total >= 10 ? 'hit' : total >= 7 ? 'partial' : 'miss';
}

export const OUTCOME_LABELS: Record<Outcome, string> = {
  hit: '10+ · Success',
  partial: '7–9 · Mixed success',
  miss: '6− · Miss',
};

/** "2d6 (4, 5) + 1 − STR (2)" */
export function describeRoll(result: RollResult): string {
  return result.terms
    .map((t, i) => {
      const op = t.sign === -1 ? (i === 0 ? '−' : ' − ') : i === 0 ? '' : ' + ';
      switch (t.kind) {
        case 'dice':
          return `${op}${t.count}d${t.sides} (${t.rolls.join(', ')})`;
        case 'mod':
          return t.label ? `${op}${t.label} (${t.value})` : `${op}${t.value}`;
        case 'stat':
          return t.die
            ? `${op}${t.name.toUpperCase()} d${t.die.sides} (${t.die.roll})`
            : `${op}${t.name.toUpperCase()} (${t.value})`;
      }
    })
    .join('');
}

/** Canonical short form of an expression, e.g. "2d6+1-str". */
export function formatExpression(terms: Term[]): string {
  return terms
    .map((t, i) => {
      const op = t.sign === -1 ? '-' : i === 0 ? '' : '+';
      return op + (t.kind === 'dice' ? `${t.count}d${t.sides}` : t.kind === 'mod' ? String(t.value) : t.name);
    })
    .join('');
}
