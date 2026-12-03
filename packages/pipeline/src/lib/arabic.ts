/**
 * Arabic text helpers for the rules-first stages.
 *
 * Two rules govern everything here:
 * 1. Never mutate the source text. `stripWithMap` returns a diacritic-free view
 *    *plus* an index map, so every offset found by a rule can be translated
 *    back to the original string. `raw_name` is sliced from the original, so it
 *    keeps the tashkeel exactly as printed (decisions.md D4).
 * 2. Matching uses a separate, lossy normalisation (`normalizeForMatch`) that
 *    is never written anywhere.
 */

/** Harakat, Quranic marks and tatweel. */
const DIACRITICS = /[\u0610-\u061a\u064b-\u065f\u0670\u06d6-\u06ed\u0640]/;

export interface StrippedText {
  /** The input with diacritics and tatweel removed. */
  text: string;
  /** `map[i]` is the index in the original string of `text[i]`. */
  map: number[];
}

export function stripWithMap(input: string): StrippedText {
  const chars: string[] = [];
  const map: number[] = [];

  for (let i = 0; i < input.length; i += 1) {
    const char = input[i] as string;
    if (DIACRITICS.test(char)) continue;
    chars.push(char);
    map.push(i);
  }

  return { text: chars.join(''), map };
}

/** Removes diacritics only. Used where offsets are irrelevant. */
export function stripDiacritics(input: string): string {
  return stripWithMap(input).text;
}

const ALEF = /[\u0622\u0623\u0625\u0671]/g;
const TATWEEL = /\u0640/g;

/**
 * Lossy form used for term matching only: unify alef forms, drop tatweel,
 * collapse whitespace, strip punctuation. Never store the result.
 */
export function normalizeForMatch(input: string): string {
  return stripDiacritics(input)
    .replace(ALEF, '\u0627')
    .replace(TATWEEL, '')
    .replace(/[\u060c\u061b\u061f.,:;()[\]{}"'«»\u2013\u2014-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Trims stray punctuation and separators from a verbatim slice. */
export function trimVerbatim(slice: string): string {
  return slice
    .replace(/[\u200e\u200f\u061c\u202a-\u202e]/g, ' ')
    // A lone haraka can survive as its own token when the source separates it
    // with a space («الأَنْصَارِيّ َ ـ رضى الله عنه»).
    .replace(/\s+[\u064b-\u0652]+\s*$/, '')
    .replace(/^[\s\u060c:;،."'«»\u2013\u2014]+/, '')
    .replace(/[\s\u060c:;،."'«»\u2013\u2014]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Splits the original text at a stripped-text offset, returning the original
 * slice `[start, end)` mapped back through the index table.
 */
export function originalSlice(
  stripped: StrippedText,
  original: string,
  start: number,
  end: number,
): string {
  const first = stripped.map[start];
  if (first === undefined) return '';
  const lastIndex = stripped.map[end - 1];
  const last = lastIndex === undefined ? original.length : lastIndex + 1;
  return original.slice(first, last);
}

/** Number of words in a stripped slice, used for sanity checks. */
export function wordCount(text: string): number {
  return normalizeForMatch(text).split(' ').filter(Boolean).length;
}
