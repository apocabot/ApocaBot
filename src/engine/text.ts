/**
 * Player-written text is kept close to plain text. It's cleaned when it's saved and again when
 * it's read (rows saved before this cleaning existed, and v1 data, may hold anything).
 *
 * - Names (characters, custom moves, relationship names, conditions, change notes): plain text on
 *   one line. No Discord formatting, mentions or links, so a name can't break the message it's
 *   shown in or pass for a mention of the GM.
 * - Free text (gear, notes, custom move text): simple emphasis and lists stay, but mentions,
 *   headings and code fences go, masked links show their address, so an entry can't take over a shared sheet.
 *
 * Both are idempotent: cleaning cleaned text changes nothing.
 */

/** Invisible format characters (zero-width spaces, direction overrides...), except the zero-width joiner in emoji. */
const INVISIBLE = /(?!\u200d)\p{Cf}/gu;
/** Control characters other than newline. */
// eslint-disable-next-line no-control-regex -- removing control characters is the point
const CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g;
/** Discord mentions and similar: <@123>, <@!123>, <@&123>, <#123>, </cmd:123>, <:emoji:123>. */
const ANGLE_TOKEN = /<(@!?|@&|#|\/[^:>]+:|a?:\w+:)\d+>/g;
const SCHEME = /\b[a-z][a-z0-9+.-]*:\/\//gi;

function common(s: string): string {
  return s
    .normalize('NFC')
    .replace(/\[([^\]\n]*)\]\(<?([^)\s>]*)>?\)/g, (_, text: string, url: string) =>
      text.trim() && text.trim() !== url ? `${text} (${url})` : url,
    )
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, ' ')
    .replace(INVISIBLE, '')
    .replace(CONTROL, '')
    .replace(ANGLE_TOKEN, (_, kind: string) => {
      if (kind.startsWith('#')) return '#channel';
      if (kind.startsWith('@&')) return '@role';
      if (kind.startsWith('@')) return '@someone';
      if (kind.startsWith('/')) return kind.slice(0, -1);
      return kind.replace(/^a?/, ''); // :emoji:
    });
}

/**
 * A name: one line, no formatting characters, no links, at most `max` characters. Underscores
 * become spaces ("Bob_the_Builder" reads as "Bob the Builder"). May return ''.
 */
export function plainName(s: string, max: number): string {
  return (
    common(s)
      .replace(SCHEME, '')
      .replace(/_/g, ' ')
      .replace(/[*~`|\\[\]]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      // A name may start a line (lists, headings), where these would format it.
      .replace(/^(?:#+|-#|[-+]|\d+[.)]|>+)(?: |$)/, '')
      .trim()
      .slice(0, max)
      .trim()
  );
}

/**
 * Free text: keeps lines, **bold**, *italics* and lists. Masked links become "text (url)", headings
 * and subtext lose their markers, code fences become ''' (an unclosed fence would swallow the rest
 * of the message), and runs of blank lines shrink to one. May return ''.
 */
export function plainText(s: string): string {
  return common(s)
    .replace(/^[ \t]*(#{1,3}|-#)[ \t]+/gm, '')
    .replace(/```/g, "'''")
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
