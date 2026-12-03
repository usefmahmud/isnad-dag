import { TAHWIL_MARKER, lookupTerm } from '@isnad/shared';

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

/**
 * The terms themselves live in `@isnad/shared` (terms.ts): the splitter, the
 * segmenter and the M2 corpus run all read that one table. A term token is a
 * slot boundary; whether it opens a hearing claim, a weak link or just a speech
 * verb decides how the slot is written out.
 */

/** Text that trails a Companion's name and is not part of it. */
const NAME_TAIL =
  /\s+(?:رض[يى]\s+الله\s+عن(?:هما|هم|هن|ها|ه)|رحمه\s+الله|عليه\s+السلام|على\s+المنبر|وهو\s+يقول|صلى\s+الله\s+عليه\s+وسلم|زوج\s+النبي|أم\s+المؤمنين)(?=\s|$)/;

/**
 * Longest run of words a narrator name may occupy. The cap is a guard against a
 * matn clause being read as a name; gold names reach eleven words
 * («أبو الطاهر أحمد بن عمرو بن عبد الله بن عمرو بن سرح المصري»).
 */
const NAME_MAX_WORDS = 14;

/** A slot that is really the Prophet ﷺ: the graph adds that edge itself. */
function isProphetClause(words: readonly string[]): boolean {
  const [first, second] = words;
  if (first === 'النبي' || first === 'النبيّ') return true;
  if (first === 'رسول' && second === 'الله') return true;
  if (first === 'نبي' && second === 'الله') return true;
  if (first === 'كان' && (second === 'النبي' || second === 'رسول')) return true;
  if (lookupTerm(first)?.kind === 'link' && (second === 'النبي' || second === 'رسول')) return true;
  return false;
}

/** Words that prove a "name" is really a narrative clause. */
const CLAUSE_WORDS = new Set([
  'إنه',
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

/** Where the chain names the Prophet ﷺ, and the term that introduced him. */
export interface ProphetSlot {
  start: number;
  end: number;
  term: string | null;
}

export interface Segment {
  slots: Slot[];
  /** True when the branch opens with a sama' term (سماع); false for muallaq. */
  startsWithSama: boolean;
  /** True when the branch explicitly ends at «رسول الله ﷺ» / «النبي ﷺ». */
  reachesProphet: boolean;
  /**
   * The Prophet ﷺ is the graph root, never a narrator row, so he is not in
   * `slots`; his position is kept here because the *splitter* needs to know
   * exactly where the chain hands over to him (decisions.md D13).
   */
  prophet: ProphetSlot | null;
  notes: string[];
}

export interface SegmentedIsnad {
  segments: Segment[];
  /** Whole-isnad notes, e.g. an editorial aside was blanked out. */
  notes: string[];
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

/** Splits one isnad at every standalone tahwil marker. */
function splitTahwil(text: string): Array<{ start: number; end: number }> {
  const ranges: Array<{ start: number; end: number }> = [];
  let cursor = 0;
  for (const token of tokenize(text)) {
    const bare = token.text.replace(/[\u060c\u061b.:;،]+$/g, '');
    if (bare === TAHWIL_MARKER) {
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
  let prophet: ProphetSlot | null = null;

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
      // The title itself («رسول الله», «النبي», «كان النبي») is the edge; the
      // words that follow it are the report, so the slot ends with the title
      // even when no honorific separates the two.
      const titleWords = words[0] === 'كان' ? (words[1] === 'رسول' ? 3 : 2) : words[0] === 'النبي' ? 1 : 2;
      const titleEnd = buffer[Math.min(buffer.length, titleWords) - 1];
      // The *first* mention in a branch is the handover; a later «فقال رسول
      // الله» belongs to the matn and must not move the chain's end.
      prophet ??= {
        start: globalStart,
        end: offset + (titleEnd ? titleEnd.end : localEnd),
        term: currentTerm,
      };
      buffer = [];
      currentTerm = null;
      return;
    }

    if (rawName.length > 0) {
      const flags: string[] = [];
      if (words.length > NAME_MAX_WORDS) flags.push('name_too_long');
      // A clause word anywhere in the slot (not just after the first word): the
      // M1 hard case puts the narrative verb first («… عن عبد العزيز، قال أنس،
      // إنه ليمنعني…») and the segmenter splits it into several slots.
      if (words.some((word) => CLAUSE_WORDS.has(word))) flags.push('name_has_clause');
      if (
        words
          .slice(1)
          .some((word) => lookupTerm(word)?.kind === 'link')
      ) {
        flags.push('name_has_clause');
      }
      if (/\d/.test(rawName)) flags.push('name_has_digit');

      slots.push({ rawName, term: currentTerm, start: globalStart, end: globalEnd, flags });
    }

    buffer = [];
    currentTerm = null;
  };

  for (const token of tokenize(segmentText)) {
    const term = lookupTerm(token.text);
    if (term) {
      flush();
      currentTerm = term.kind === 'filler' ? null : term.surface;
      continue;
    }
    buffer.push(token);
  }
  flush();

  // Mu'allaq is decided by the first *link*, not by the first token: «قال مالك
  // أخبرني…» opens with a filler and then a bare name, which is exactly the
  // hanging isnad.
  const firstTerm = slots[0]?.term ?? null;
  const startsWithSama = firstTerm !== null && lookupTerm(firstTerm)?.kind === 'sama';

  return { slots, startsWithSama, reachesProphet, prophet, notes: [] };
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

/** «مسدد» / «عبد الله بن محمد» — one to five words, not a clause. */
function looksLikeName(part: string): boolean {
  const words = stripDiacritics(part)
    .split(/\s+/)
    .map((word) => word.replace(/[^\u0621-\u064a]/g, ''))
    .filter(Boolean);
  if (words.length === 0 || words.length > 5) return false;
  if (lookupTerm(words[0]!) !== null) return false;
  return true;
}

/**
 * Collective narration: «حدثنا مسدد وعبد الله بن محمد» names two shaykhs under
 * one term. Each of them transmits the rest of the chain, so the record is two
 * chains that differ only in that slot (PLAN §5.2).
 */
export function splitCollectiveName(rawName: string): string[] {
  // Two names is the common case, but «محمد بن عبيد الغبري وأبو كامل الجحدري
  // وأحمد بن عبده» is real (Muslim 8.02): split on every و, not just one.
  const parts = rawName.split(/\s+و\s+/);
  if (parts.length < 2) return [rawName];
  if (!parts.every((part) => looksLikeName(part))) return [rawName];
  return parts.map((part) => part.trim());
}

const MAX_COLLECTIVE_VARIANTS = 8;

/**
 * Expands every branch into one branch per collective combination. A record
 * with no collective narration comes back unchanged (the common case).
 */
export function expandCollective(segmented: SegmentedIsnad): SegmentedIsnad {
  const expanded: Segment[] = [];

  for (const segment of segmented.segments) {
    let variants: Slot[][] = [[]];
    for (const slot of segment.slots) {
      const names = splitCollectiveName(slot.rawName);
      variants = variants.flatMap((variant) =>
        names.map((name) => [...variant, { ...slot, rawName: name, flags: [...slot.flags] }]),
      );
      if (variants.length > MAX_COLLECTIVE_VARIANTS) {
        variants = variants.slice(0, MAX_COLLECTIVE_VARIANTS);
      }
    }

    for (const slots of variants) {
      expanded.push({ ...segment, slots, notes: [...segment.notes] });
    }
  }

  return { segments: expanded, notes: [...segmented.notes] };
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
