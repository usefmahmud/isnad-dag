import { FILLER_SURFACES, LINK_SURFACES, SAMA_SURFACES, termLookupKey } from '@isnad/shared';

/**
 * Structural boundary: where the isnad ends, read off the narrator chain.
 *
 * D13 fixes the convention — the isnad ends after the last narrator slot, with
 * its trailing honorific, and a handover clause («قال رسول الله ﷺ … يقول»)
 * belongs to the isnad. Asking the model for that cut is where the gold-set
 * boundary errors come from: the model quotes a plausible cut, but its judgment
 * of story matns drifts.
 *
 * The chains already say where the last narrator is, so the cut can be *derived*:
 * take the last resolved link end and consume what may only be transmission
 * material — honorifics, speech verbs, the Prophet's name — stopping at the first
 * content word. `range` returns the conservative and generous versions so the
 * caller can clamp the model's own answer instead of replacing it.
 */

interface Token {
  word: string;
  start: number;
  end: number;
}

const LETTER = /[\u0621-\u064a]/;
const MARK = /[\u0610-\u061a\u064b-\u065f\u0670\u06d6-\u06ed\u0640]/;
const isWordChar = (char: string): boolean => LETTER.test(char) || MARK.test(char);
const MARKS = /[\u0610-\u061a\u064b-\u065f\u0670\u06d6-\u06ed\u0640]/g;

function normalizeWord(word: string): string {
  return word
    .replace(MARKS, '')
    .replace(/[\u0622\u0623\u0625\u0671]/g, '\u0627')
    .replace(/\u0649/g, '\u064a')
    .replace(/\u0629/g, '\u0647');
}

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  while (index < text.length) {
    while (index < text.length && !isWordChar(text[index] as string)) index += 1;
    const start = index;
    while (index < text.length && isWordChar(text[index] as string)) index += 1;
    const word = normalizeWord(text.slice(start, index));
    // A lone «ـ» (tatweel) is a separator, not a token.
    if (word.length > 0) tokens.push({ word, start, end: index });
  }
  return tokens;
}

const HONORIFIC_HEADS = new Set(['صلي', 'رضي', 'رحمه', 'رحمها', 'رحمهم']);
const HONORIFIC_TAILS = new Set([
  'الله',
  'عنه',
  'عنها',
  'عنهما',
  'عنهم',
  'عليه',
  'عليها',
  'عليهما',
  'عليهم',
  'وسلم',
  'السلام',
  'تعالي',
]);
/**
 * The transmission vocabulary is *derived* from `@isnad/shared`, never restated
 * here: a second list drifts, and the single-source-of-truth test fails it.
 */
const keysOf = (surfaces: readonly string[]): string[] => surfaces.map((surface) => termLookupKey(surface));

const TRANSMISSION = new Set([
  ...keysOf([...SAMA_SURFACES, ...LINK_SURFACES, ...FILLER_SURFACES]),
  // «عنه» closes a name but is not a term of its own in the lexicon.
  termLookupKey('عنه'),
]);
const CONNECTIVE_AN = new Set(
  keysOf(LINK_SURFACES).filter((key) => key !== termLookupKey('عن')),
);
const PROPHET = new Set(['رسول', 'النبي', 'نبي']);
const SPEECH = new Set(keysOf(FILLER_SURFACES));

/** Consumes an honorific formula at `index`; returns the new index. */
function skipHonorific(tokens: Token[], index: number): number {
  const head = tokens[index];
  if (!head || !HONORIFIC_HEADS.has(head.word)) return index;
  return skipHonorificTail(tokens, index + 1);
}

/** Consumes the tail of a formula already opened («رسول الله ﷺ» → «الله», «وسلم»). */
function skipHonorificTail(tokens: Token[], index: number): number {
  let cursor = index;
  while (cursor < tokens.length && HONORIFIC_TAILS.has(tokens[cursor]!.word)) cursor += 1;
  return cursor;
}

/**
 * Consumes every honorific form at `index`: «صلى الله عليه وسلم» as a whole,
 * «الله عليه وسلم» as a tail, and the two in sequence after «رسول الله».
 */
function skipHonorifics(tokens: Token[], index: number): number {
  let cursor = index;
  for (let guard = 0; guard < 6; guard += 1) {
    const next = Math.max(skipHonorific(tokens, cursor), skipHonorificTail(tokens, cursor));
    if (next === cursor) return cursor;
    cursor = next;
  }
  return cursor;
}

/** True when the token after `index` is followed by a colon (speech marker). */
function followedByColon(text: string, token: Token): boolean {
  let cursor = token.end;
  while (cursor < text.length && /[\s\u200e\u200f]/.test(text[cursor] as string)) cursor += 1;
  return /[:؛]/.test(text[cursor] as string);
}

export interface StructuralRange {
  /** Cut right after the last narrator (plus honorific). */
  min: number;
  /** Cut after the handover clause to the Prophet, when the text has one. */
  max: number;
}

/**
 * @param text   the isnad text the link ends point into
 * @param linkEnds  end offsets of every resolved narrator name in `text`
 */
export function structuralRange(text: string, linkEnds: readonly number[]): StructuralRange | null {
  if (linkEnds.length === 0) return null;
  const tokens = tokenize(text);
  if (tokens.length === 0) return null;
  const lastEnd = Math.max(...linkEnds);
  let lastIndex = -1;
  for (let index = 0; index < tokens.length; index += 1) {
    if ((tokens[index] as Token).start < lastEnd) lastIndex = index;
  }
  if (lastIndex < 0) return null;

  // The cut belongs *before* the first character that is not part of the
  // isnad, so `isnadText` keeps its trailing separators and `matnText` starts
  // on the matn's own first letter.
  const min = (() => {
    const after = skipHonorific(tokens, lastIndex + 1);
    return after < tokens.length ? (tokens[after] as Token).start : text.length;
  })();

  let cursor = lastIndex + 1;
  let guard = 0;
  while (cursor < tokens.length && guard < 80) {
    guard += 1;
    const token = tokens[cursor] as Token;
    const afterHonorific = skipHonorific(tokens, cursor);
    if (afterHonorific > cursor) {
      cursor = afterHonorific;
      continue;
    }
    if (PROPHET.has(token.word)) {
      cursor = skipHonorifics(tokens, cursor + 1);
      continue;
    }
    if (CONNECTIVE_AN.has(token.word)) {
      // «أن الحارث بن هشام سأل…» opens a story matn; «أن النبي ﷺ» hands over.
      const next = tokens[cursor + 1];
      if (!next || !PROPHET.has(next.word)) break;
      cursor += 1;
      continue;
    }
    if (TRANSMISSION.has(token.word)) {
      cursor += 1;
      continue;
    }
    // A content word. It can still belong to the isnad when it is a short
    // insertion («على المنبر») that runs into a Prophet handover: «… عَلَى
    // الْمِنْبَرِ، قَالَ : سَمِعْتُ رَسُولَ اللَّهِ ﷺ، يَقُولُ :».
    let lookahead = cursor + 1;
    let prophetAt = -1;
    while (lookahead < tokens.length && lookahead <= cursor + 8) {
      if (PROPHET.has((tokens[lookahead] as Token).word)) {
        prophetAt = lookahead;
        break;
      }
      lookahead += 1;
    }
    if (prophetAt < 0) break;
    // «… رسول الله ﷺ» then either a speech verb or a colon.
    let after = skipHonorifics(tokens, prophetAt + 1);
    if (after < tokens.length && SPEECH.has((tokens[after] as Token).word)) after = skipHonorifics(tokens, after + 1);
    else if (!followedByColon(text, tokens[prophetAt] as Token)) break;
    cursor = after;
  }

  const max = cursor < tokens.length ? (tokens[cursor] as Token).start : text.length;
  return { min, max: Math.max(min, max) };
}

/**
 * Moves a cut that landed *before* a handover clause to the clause's end.
 *
 * Models sometimes start the matn on «أن رسول الله ﷺ كان…» — but per D13 the
 * handover belongs to the isnad and the matn starts with what the Prophet said
 * or did. Only a run that actually names the Prophet is trimmed, so a matn that
 * genuinely opens with «قال» or «أن الحارث بن هشام سأل…» is left alone.
 */
export function trimHandoverPrefix(text: string, cut: number): number {
  const tokens = tokenize(text);
  const index = tokens.findIndex((token) => token.start >= cut);
  if (index < 0) return cut;
  const head = tokens[index] as Token;
  if (!(TRANSMISSION.has(head.word) || CONNECTIVE_AN.has(head.word))) return cut;

  let cursor = index;
  let sawProphet = false;
  while (cursor < tokens.length) {
    const token = tokens[cursor] as Token;
    if (PROPHET.has(token.word)) {
      sawProphet = true;
      cursor += 1;
      continue;
    }
    if (TRANSMISSION.has(token.word) || CONNECTIVE_AN.has(token.word) || HONORIFIC_TAILS.has(token.word)) {
      cursor += 1;
      continue;
    }
    if (HONORIFIC_HEADS.has(token.word)) {
      cursor = skipHonorifics(tokens, cursor);
      continue;
    }
    break;
  }
  if (!sawProphet || cursor >= tokens.length || cursor === index) return cut;
  return (tokens[cursor] as Token).start;
}
