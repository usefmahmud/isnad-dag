import { originalSlice, stripDiacritics, stripWithMap, trimVerbatim } from './arabic';

/**
 * The rules that turn a pre-split isnad into narrator slots.
 *
 * This module is the single implementation shared by `split-isnad` (which only
 * sanity-checks it) and `extract-chain` (which writes it out). Keeping one
 * implementation is what stops the two stages disagreeing about where a name
 * starts — the failure mode PLAN §8 lists under "similar narrator names".
 *
 * Nothing here interprets or corrects a name: a slot is a verbatim slice of the
 * source (diacritics kept), and anything the rules are unsure about becomes a
 * flag on the slot instead of a silent fix.
 */

const SAMA = new Set([
  'حدثنا',
  'حدثني',
  'حدثتنا',
  'حدثتني',
  'أخبرنا',
  'أخبرني',
  'أخبرتنا',
  'أنبأنا',
  'أنبأني',
  'نبأنا',
  'نبأني',
  'سمعت',
  'سمع',
  'سمعنا',
  'سمعوا',
]);

const LINK = new Set(['عن', 'أن', 'أنه', 'أنها', 'أنهم', 'أنهما']);

const FILLER = new Set([
  'قال',
  'قالت',
  'قالا',
  'قالوا',
  'يقول',
  'تقول',
  'يقولون',
  'تقولون',
  // «أخبره / حدثه» take a pronoun object: they end a name, they do not start one.
  'أخبره',
  'أخبرها',
  'أخبرهم',
  'أخبرهما',
  'حدثه',
  'حدثها',
  'حدثهم',
  'حدثهما',
]);

/** Text that trails a Companion's name and is not part of it. */
const NAME_TAIL =
  /\s+(?:رض[يى]\s+الله\s+عن(?:ه|هما|هم|ها|هن)|رحمه\s+الله|عليه\s+السلام|على\s+المنبر|وهو\s+يقول|صلى\s+الله\s+عليه\s+وسلم)(?=\s|$)/;

/** A slot that is really the Prophet ﷺ: the graph adds that edge itself. */
function isProphetClause(words: readonly string[]): boolean {
  const [first, second] = words;
  if (first === 'النبي' || first === 'النبيّ') return true;
  if (first === 'رسول' && second === 'الله') return true;
  if (first === 'كان' && (second === 'النبي' || second === 'رسول')) return true;
  if (first === 'أن' && (second === 'النبي' || second === 'رسول')) return true;
  return false;
}

/** Words that prove a "name" is really a narrative clause. */
const CLAUSE_WORDS = new Set([
  'إنه',
  'أنه',
  'أنها',
  'كنت',
  'كنا',
  'ليمنعني',
  'أحدثكم',
  'يحدث',
  'سمعته',
  'قلت',
]);

export interface Slot {
  /** Verbatim, diacritics included, exactly as printed. */
  rawName: string;
  /** The term that introduced him (`حدثنا`, `عن`, …) or null when mu'allaq. */
  term: string | null;
  /** Offset of the slot inside the isnad text. */
  start: number;
  end: number;
  flags: string[];
}

export interface Segment {
  slots: Slot[];
  /** True when the branch opens with a sama' term (سماع); false for mu'allaq. */
  startsWithSama: boolean;
  /** True when the branch explicitly ends at «رسول الله ﷺ» / «النبي ﷺ». */
  reachesProphet: boolean;
  notes: string[];
}

export interface SegmentedIsnad {
  segments: Segment[];
  /** Whole-isnad notes, e.g. an editorial aside was blanked out. */
  notes: string[];
}

/** `وحدثنا` → `حدثنا`; punctuation stripped. For term matching only. */
function termKey(token: string): string {
  let key = token.replace(/^[\u060c\u061b.:;،"«»]+|[\u060c\u061b.:;،"«»]+$/g, '');
  if (key.length > 2 && key.startsWith('و')) key = key.slice(1);
  if (key.length > 2 && key.startsWith('ف')) key = key.slice(1);
  return key;
}

/**
 * Bukhari occasionally interrupts a chain with an editorial comparison, e.g.
 * «قال حدثني إسماعيل بن أبي خالد، على غير ما حدثناه الزهري، قال سمعت…». The
 * clause is not a narrator; it is blanked out (same length, offsets preserved).
 */
const ASIDE = /على\s+غير\s+ما\s+حدثناه?\s+\S+/;

interface Token {
  text: string;
  start: number;
  end: number;
}

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  const pattern = /\S+/g;
  for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
    tokens.push({ text: match[0], start: match.index, end: match.index + match[0].length });
  }
  return tokens;
}

function splitTahwil(text: string): Array<{ start: number; end: number }> {
  const ranges: Array<{ start: number; end: number }> = [];
  let cursor = 0;
  for (const token of tokenize(text)) {
    const bare = token.text.replace(/[\u060c\u061b.:;،]+$/g, '');
    if (bare === 'ح') {
      ranges.push({ start: cursor, end: token.start });
      cursor = token.end;
    }
  }
  ranges.push({ start: cursor, end: text.length });
  return ranges.filter((range) => text.slice(range.start, range.end).trim().length > 0);
}

function buildSegment(
  segmentText: string,
  offset: number,
  stripped: ReturnType<typeof stripWithMap>,
  original: string,
): Segment {
  const slots: Slot[] = [];
  let buffer: Token[] = [];
  let currentTerm: string | null = null;
  let reachesProphet = false;

  const flush = (): void => {
    if (buffer.length === 0) {
      currentTerm = null;
      return;
    }

    const localStart = buffer[0]!.start;
    const localEnd = buffer[buffer.length - 1]!.end;
    const rawSlice = segmentText.slice(localStart, localEnd);
    const tail = NAME_TAIL.exec(rawSlice);
    const nameEnd = tail ? tail.index : rawSlice.length;

    const globalStart = offset + localStart;
    const globalEnd = offset + localStart + nameEnd;
    const rawName = trimVerbatim(originalSlice(stripped, original, globalStart, globalEnd));

    const words = stripDiacritics(rawName)
      .split(/\s+/)
      .map((word) => word.replace(/[^\u0621-\u064a]/g, ''))
      .filter(Boolean);

    if (words.length > 0 && isProphetClause(words)) {
      // The chain has reached the Prophet ﷺ — exactly what the boundary rule cut
      // at. He is the graph root, never a narrator row.
      reachesProphet = true;
      buffer = [];
      currentTerm = null;
      return;
    }

    if (rawName.length > 0) {
      const flags: string[] = [];
      if (words.length > 8) flags.push('name_too_long');
      if (words.slice(1).some((word) => CLAUSE_WORDS.has(word))) flags.push('name_has_clause');
      if (/\d/.test(rawName)) flags.push('name_has_digit');

      slots.push({ rawName, term: currentTerm, start: globalStart, end: globalEnd, flags });
    }

    buffer = [];
    currentTerm = null;
  };

  for (const token of tokenize(segmentText)) {
    const key = termKey(token.text);
    if (SAMA.has(key)) {
      flush();
      currentTerm = key;
      continue;
    }
    if (LINK.has(key)) {
      flush();
      currentTerm = key;
      continue;
    }
    if (FILLER.has(key)) {
      flush();
      currentTerm = null;
      continue;
    }
    buffer.push(token);
  }
  flush();

  // Mu'allaq is decided by the first *link*, not by the first token: «قال مالك
  // أخبرني…» opens with a filler and then a bare name, which is exactly the
  // hanging isnad.
  const firstTerm = slots[0]?.term ?? null;
  const startsWithSama = firstTerm !== null && SAMA.has(firstTerm);

  return { slots, startsWithSama, reachesProphet, notes: [] };
}

/**
 * Segments one isnad into branches (`ح` starts a new one) and each branch into
 * narrator slots, in text order: index 0 is the compiler's shaykh, the last slot
 * is closest to the Prophet ﷺ.
 */
export function segmentIsnad(isnadText: string): SegmentedIsnad {
  const stripped = stripWithMap(isnadText);
  const notes: string[] = [];

  let view = stripped.text;
  const aside = ASIDE.exec(view);
  if (aside) {
    notes.push('editorial_aside_removed');
    view = view.slice(0, aside.index) + ' '.repeat(aside[0].length) + view.slice(aside.index + aside[0].length);
  }

  const segments = splitTahwil(view).map((range) =>
    buildSegment(view.slice(range.start, range.end), range.start, stripped, isnadText),
  );

  return { segments, notes };
}

/** Every slot in reading order across all branches. */
export function flattenSlots(segmented: SegmentedIsnad): Slot[] {
  return segmented.segments.flatMap((segment) => segment.slots);
}

/** Every structural property the rules detected, for logging. */
export function reviewFlags(segmented: SegmentedIsnad): string[] {
  const flags = new Set<string>();
  if (segmented.segments.length > 1) flags.add('tahwil');
  for (const segment of segmented.segments) {
    if (!segment.startsWithSama) flags.add('muallaq');
    for (const slot of segment.slots) {
      for (const flag of slot.flags) flags.add(flag);
    }
  }
  if (segmented.segments.every((segment) => segment.slots.length === 0)) {
    flags.add('no_narrator_slots');
  }
  return [...flags];
}
