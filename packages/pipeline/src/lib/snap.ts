/**
 * Snap-to-source: turn whatever the model *meant* into an offset into the
 * original, vocalised string.
 *
 * The model reasons about the text; it does not reliably re-type it. Every
 * boundary and every `rawName` is therefore located in a normalised view that
 * carries `map[i] = original index`, and the actual slice is cut from the
 * source. That makes the verbatim invariant (D4) true by construction instead of
 * something a validator has to police after the fact.
 */

const DIACRITICS = /[\u0610-\u061a\u064b-\u065f\u0670\u06d6-\u06ed\u0640\u200e\u200f\u061c]/;
const PUNCTUATION = /[\u060c\u061b\u061f.,:;!?()[\]{}"'«»\u2013\u2014\u2026|/\\-]/;

/**
 * Formulas that sit *inside* what reads like one phrase («… عَائِشَة … ـ رضى
 * الله عنها ـ أَنَّ الْحَارِث …»). They are noise for both the boundary and the
 * name search, so the matching view drops them; the map still points at the
 * original characters, so nothing is lost from the slice.
 */
const HONORIFICS =
  /(?:صلي|رضي|رحمه|رحمها|رحمهم)(?: الله)?(?: (?:عنهما|عنهم|عنها|عنه|عليهما|عليهم|عليها|عليه|السلام|وسلم|تعالي))*/g;

export interface ViewOptions {
  /** Drop honorific formulas from the view (default true). */
  honorifics?: boolean;
}

export interface MatchView {
  /** Diacritic-free, letter-unified view with single spaces. */
  view: string;
  /** `map[i]` is the index in the original string of `view[i]`. */
  map: number[];
}

/** Builds the matching view and the index map back into `text`. */
export function buildView(text: string, options: ViewOptions = {}): MatchView {
  const chars: string[] = [];
  const map: number[] = [];
  let lastSpace = true; // trims leading spaces for free, like `trim()`

  for (let i = 0; i < text.length; i += 1) {
    let char = text[i] as string;
    if (DIACRITICS.test(char)) continue;
    if (char === '\uFDFA' || char === '\uFDFB') {
      char = ' ';
    } else if (/[\u0622\u0623\u0625\u0671]/.test(char)) char = '\u0627';
    else if (char === '\u0649') char = '\u064a';
    else if (char === '\u0629') char = '\u0647';
    else if (/[\u0624\u0626\u0621]/.test(char)) continue;
    else if (PUNCTUATION.test(char) || /\s/.test(char)) char = ' ';
    if (char === ' ') {
      if (lastSpace) continue;
      lastSpace = true;
    } else {
      lastSpace = false;
    }
    chars.push(char);
    map.push(i);
  }
  while (chars.length > 0 && chars[chars.length - 1] === ' ') {
    chars.pop();
    map.pop();
  }

  if (options.honorifics === false) return { view: chars.join(''), map };

  // Splice out the honorific formulas, keeping every surviving char's map entry.
  const view = chars.join('');
  const keptChars: string[] = [];
  const keptMap: number[] = [];
  let cursor = 0;
  HONORIFICS.lastIndex = 0;
  for (let match = HONORIFICS.exec(view); match !== null; match = HONORIFICS.exec(view)) {
    for (let index = cursor; index < match.index; index += 1) {
      keptChars.push(view[index] as string);
      keptMap.push(map[index] as number);
    }
    if (keptChars.length > 0 && keptChars[keptChars.length - 1] !== ' ') {
      keptChars.push(' ');
      keptMap.push(map[match.index] as number);
    }
    cursor = match.index + match[0].length;
  }
  for (let index = cursor; index < view.length; index += 1) {
    keptChars.push(view[index] as string);
    keptMap.push(map[index] as number);
  }
  // Collapse the spaces the removal may have doubled.
  const outChars: string[] = [];
  const outMap: number[] = [];
  let spaceSeen = true;
  for (let index = 0; index < keptChars.length; index += 1) {
    const char = keptChars[index] as string;
    if (char === ' ') {
      if (spaceSeen) continue;
      spaceSeen = true;
    } else {
      spaceSeen = false;
    }
    outChars.push(char);
    outMap.push(keptMap[index] as number);
  }
  while (outChars.length > 0 && outChars[outChars.length - 1] === ' ') {
    outChars.pop();
    outMap.pop();
  }
  return { view: outChars.join(''), map: outMap };
}

export interface FragmentLocation {
  /** Start index in the ORIGINAL string. */
  start: number;
  /** End index (exclusive) in the ORIGINAL string. */
  end: number;
  /** Fraction of the fragment's words that were actually found, 0..1. */
  coverage: number;
}

export interface LocateOptions {
  /**
   * Prefer the occurrence nearest this original-string index. Used as a
   * tiebreaker when a short fragment («قال رسول الله») repeats.
   */
  near?: number;
  /** Minimum word coverage to accept a fuzzy match (default 0.95). */
  minCoverage?: number;
  /** Never accept a hit starting before this original index. */
  from?: number;
}

/**
 * Finds `fragment` in `source`, ignoring diacritics, letter variants and
 * punctuation, and returns where it sits in the ORIGINAL string.
 *
 * Exact matches on the normalised view are preferred. If none is found the
 * fragment's tail is trimmed word by word (the model paraphrases the end far
 * more often than the head) and the longest prefix that does occur wins, as long
 * as it covers at least `minCoverage` of the words. Returns `null` below that —
 * a guess is worse than a flagged record.
 */
export function locateFragment(source: string, fragment: string, options: LocateOptions = {}): FragmentLocation | null {
  const needle = buildView(fragment).view;
  if (needle.length === 0) return null;
  const haystack = buildView(source);
  const words = needle.split(' ');
  const minCoverage = options.minCoverage ?? 0.95;
  const minWords = Math.min(3, words.length);

  for (let take = words.length; take >= 1; take -= 1) {
    if (take < minWords) break;
    const sub = words.slice(0, take).join(' ');
    const coverage = take / words.length;
    if (coverage + 1e-9 < minCoverage) break;

    const hits: FragmentLocation[] = [];
    let from = 0;
    for (;;) {
      const position = haystack.view.indexOf(sub, from);
      if (position < 0) break;
      const start = haystack.map[position];
      const end = (haystack.map[position + sub.length - 1] ?? start) + 1;
      if (start !== undefined && (options.from === undefined || start >= options.from)) {
        hits.push({ start, end, coverage });
      }
      from = position + 1;
    }
    if (hits.length === 0) continue;
    if (options.near === undefined) return hits[0] as FragmentLocation;
    hits.sort((left, right) => Math.abs(left.start - options.near!) - Math.abs(right.start - options.near!));
    return hits[0] as FragmentLocation;
  }
  return null;
}

/**
 * Moves a raw model offset onto a word start.
 *
 * Counting characters is exactly the kind of thing a model gets approximately
 * right, so an offset can land inside a word's harakat, on the quote before it,
 * or in the gap between two words. The cut becomes the start of the word the
 * offset falls inside; an offset in a gap takes the nearer word start; the end
 * of the text is preserved so "no matn" stays expressible.
 */
export function snapCut(source: string, rawOffset: number): number | null {
  if (!Number.isFinite(rawOffset)) return null;
  const offset = Math.round(rawOffset);
  if (offset < 0 || offset > source.length) return null;
  if (offset === source.length) return offset;

  const { view, map } = buildView(source);
  const starts: Array<{ start: number; end: number }> = [];
  for (let index = 0; index < view.length; index += 1) {
    const isWordStart = view[index] !== ' ' && (index === 0 || view[index - 1] === ' ');
    if (!isWordStart) continue;
    let last = index;
    while (last + 1 < view.length && view[last + 1] !== ' ') last += 1;
    const start = map[index];
    const end = (map[last] ?? start) + 1;
    if (start !== undefined) starts.push({ start, end });
  }
  if (starts.length === 0) return null;

  const inside = starts.find((word) => offset >= word.start && offset < word.end);
  if (inside) return inside.start;

  let best = starts[0]!.start;
  let bestDistance = Math.abs(best - offset);
  for (const word of starts) {
    const distance = Math.abs(word.start - offset);
    if (distance < bestDistance) {
      best = word.start;
      bestDistance = distance;
    }
  }
  return best;
}

/** First index at or after `index` that is not whitespace. */
export function skipSpace(text: string, index: number): number {
  let cursor = index;
  while (cursor < text.length && /\s/.test(text[cursor] as string)) cursor += 1;
  return cursor;
}

export interface ResolvedName {
  /** Verbatim slice of the source, trailing honorific trimmed. */
  rawName: string;
  start: number;
  end: number;
}

/**
 * Locates one narrator name inside the isnad and returns the source slice.
 *
 * `from` makes the search sequential so a repeated short name («محمد») binds to
 * the next occurrence instead of an earlier one.
 */
export function resolveNameInIsnad(isnadText: string, name: string, from = 0): ResolvedName | null {
  const hit = locateFragment(isnadText, name, { from, minCoverage: 0.6 });
  if (!hit) return null;
  // Extend the end over trailing harakat so the slice is the whole printed
  // word («الزُّبَيْرِ», not «الزُّبَيْر»).
  let end = hit.end;
  while (end < isnadText.length && DIACRITICS.test(isnadText[end] as string)) end += 1;
  const raw = isnadText.slice(hit.start, end);
  const slice = raw.trim();
  if (slice.length === 0) return null;
  const start = hit.start + (raw.length - raw.trimStart().length);
  return { rawName: slice, start, end: start + slice.length };
}
