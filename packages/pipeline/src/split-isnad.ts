import { pathToFileURL } from 'node:url';

import {
  RawHadithSchema,
  type SplitResult,
  SplitResultSchema,
  CLAUSE_WORDS,
  SAMA_SURFACES,
  TAHWIL_MARKER,
  lookupTerm,
  termLookupKey,
  TERM_LEXICON_VERSION,
} from '@isnad/shared';

import { originalSlice, stripDiacritics, stripWithMap, trimVerbatim } from './lib/arabic';
import { readJson, writeJson, writeJsonl } from './lib/io';
import { paths } from './lib/paths';
import { type Slot, reviewFlags, segmentIsnad } from './lib/segment';
import { readJsonlValidated, runStage } from './lib/stage';

/**
 * Phase 1, stage 2 — separate the isnad from the matn.
 *
 * Rules first, no LLM (decisions.md D1/§M1: M1 is deliberately deterministic).
 *
 * **The boundary is the end of the chain, not the last marker that can be
 * found** (decisions.md D13). The stage walks the narrator slots the segmenter
 * produces, in text order, and keeps walking while each next slot is *linked*
 * to the previous one — a transmission term in between, a plausible name, and
 * no narrative clause. The chain ends
 *
 * - at the Prophet ﷺ when a transmission term introduces him («عن النبي»,
 *   «قال رسول الله», «سمعت رسول الله», «كان النبي»): the handover clause is
 *   part of the isnad and the matn starts with what he said or did;
 * - otherwise at the last narrator, and everything after him is the matn
 *   («أن الحارث بن هشام سأل رسول الله» is the story, so the chain stops at
 *   عائشة and the «أن» clause is matn).
 *
 * The attributive tail of that last element (honorific, «قال/يقول/قالت/أنه»,
 * colon, opening quote) belongs to the isnad.
 *
 * Cases the rules are not sure about are written with `needsReview: true` and a
 * machine-readable reason — never silently guessed at. M2 replaces those flags
 * with an LLM pass; in M1 the owner sees them.
 *
 * The term lexicon itself lives in `@isnad/shared` (terms.ts) so this stage and
 * the segmenter cannot disagree about where the isnad ends.
 */

export const SAMA_TERMS = new RegExp(`^(?:${SAMA_SURFACES.join('|')})$`);

/** Bumped whenever the split rules change; part of the stage manifest params. */
export const SPLITTER_VERSION = 9;
const CLAUSE_WORD_SET = new Set(CLAUSE_WORDS);

export const TRANSMISSION_HINT = /(?:حدثنا|حدثني|أخبرنا|أخبرني|أنبأنا|سمعت|عن)/;

/** Same cap the segmenter uses, so the splitter and the chain stage agree. */
const NAME_MAX_WORDS = 14;

/** The lookup key of the bare «أن» — ambiguous between a link and a matn opener. */
const BARE_AN_KEY = termLookupKey('أن');

/**
 * Phrases that trail a name (or the Prophet ﷺ) and stay on the isnad side.
 * Matched against the diacritic-free view, so «صلى» has no harakat here.
 */
const HONORIFIC_PHRASE =
  /(?:صلى\s+الله\s+عليه\s+(?:و\s*)?سلم|عليه\s+السلام|عليه\s+الصلاة\s+والسلام|ﷺ|رض[يى]\s+الله\s+عن(?:هما|هم|هن|ها|ه)|رحمه\s+الله|رحمها\s+الله|وهو\s+يقول|على\s+المنبر|زوج\s+النبي|أم\s+المؤمنين)/g;

/** Words that may sit between two links of one chain without a term of their own. */
const GAP_FILLERS = new Set(['و', 'ف', 'ثم', 'لكن', 'ولكن', 'ح', 'يحدث', 'تحدث', 'يحدثون']);

/**
 * Speech verbs that introduce the last narrator's words. The bare «أن» is
 * deliberately absent: «عن عائشة … أن الحارث بن هشام سأل» opens the matn with
 * it, while «أنه/أنها» carry the pronoun and close the narrator's speech.
 */
const CONNECTIVE_WORD =
  // No «فقال»/«وقال»: the conjunction opens a new clause («… ﷺ فقال يا رسول
  // الله…» is the matn telling the story), while a bare «قال» right after the
  // last narrator is the attribution that introduces his words.
  /(?<!\S)(?:يقول|تقول|قال|قالت|قالا|أنه|أنها|أنهم|أنهما|أخبره|أخبرها|أخبرهم|أخبرهما|حدثه|حدثها|حدثهم|حدثهما)(?=\s|[:،"'»«]|$)/;

/** Separators a connective and an opening quote leave behind. */
const SEPARATORS = /^[\s،,.:؛"'»«]+/;

export interface SplitInput {
  hadithId: string;
  book: 'bukhari' | 'muslim';
  refNumber: number;
  /** Null for the full corpus: clustering is M4. */
  clusterId: number | null;
  arabicText: string;
}

interface ChainEnd {
  cut: number;
  boundary: 'prophet-marker' | 'last-narrator-marker';
}

interface ChainEvent {
  start: number;
  kind: 'slot' | 'prophet';
  slot: Slot | null;
  prophet: { start: number; end: number; term: string | null } | null;
}

interface ChainGap {
  /** Nothing but transmission plumbing between two links. */
  clean: boolean;
  /** The gap actually contains a transmission term («عن», «قال», «حدثنا»). */
  term: boolean;
  /** The gap carries the tahwil marker: a new branch of the same isnad starts. */
  tahwil: boolean;
  /** The last term in the gap is a speech filler («قال»/«يقول»), not a link. */
  filler: boolean;
}

/**
 * Reads what sits between two links. A clean gap carries only terms,
 * honorifics, the tahwil marker and punctuation; anything else is a clause, and
 * a clause means the chain has already ended.
 */
function readChainGap(gap: string): ChainGap {
  const rest = gap
    .replace(HONORIFIC_PHRASE, ' ')
    .replace(/[^\u0621-\u064a\s]/g, ' ');
  let term = false;
  let tahwil = false;
  let filler = false;
  for (const token of rest.split(/\s+/)) {
    if (token.length === 0) continue;
    if (token === TAHWIL_MARKER) {
      tahwil = true;
      continue;
    }
    if (GAP_FILLERS.has(token)) continue;
    const found = lookupTerm(token);
    if (found !== null) {
      term = true;
      filler = found.kind === 'filler';
      continue;
    }
    return { clean: false, term, tahwil, filler };
  }
  return { clean: true, term, tahwil, filler };
}

/**
 * Words that can never sit inside a narrator name. A slot the segmenter cut too
 * wide («أبو موسى دعا النبي», «ابن عباس، في قوله تعالى {…}», «أبو حيان التيمي،
 * بهذا الإسناد») ends at the first of them; anything before it is the name.
 */
const NAME_STOP =
  /(?:،\s*)?(?:في\s+قوله|في\s+تفسير|بهذا\s+(?:الإسناد|الحديث)|مثل\s+حديث|نحو\s+حديث)|[{([]|(?<!\S)(?:دعا|سأل|مر|صلى|نهى|بعث|قام|كتب|خرج|دخل|أتى|جاء|وجد|رأى|سمع|صام|أمر|قال|قالت|لما|يوم|بينما|بينا)(?=\s|،|$)/;

/**
 * Where the name inside a slot really ends. A tafsir slot («ابن عباس، في قوله
 * تعالى {لا تحرك به لسانك}») carries the matn from «في قوله» on, so the chain
 * ends at the name and the note is matn. Returns null when the slot cannot be a
 * name at all.
 */
function chainNameEnd(view: string, slot: Slot): number | null {
  const text = view.slice(slot.start, slot.end);
  const stop = NAME_STOP.exec(text);
  const end = stop ? slot.start + stop.index : slot.end;
  if (end <= slot.start) return null;
  if (slotWords({ ...slot, rawName: view.slice(slot.start, end) }).length === 0) return null;
  return end;
}

/** Arabic letters in a slice, used to reject a "name" that ends the record. */
function countLetters(slice: string): number {
  return (slice.match(/[\u0621-\u064a]/g) ?? []).length;
}

/** A chain link always has transmitted words after it; a matn tail does not. */
const MIN_TAIL_LETTERS = 10;

/** The next real word after an offset, skipping honorifics and punctuation. */
function nextContentWord(view: string, from: number): string | null {
  const rest = view
    .slice(from)
    .replace(HONORIFIC_PHRASE, ' ')
    .replace(/[^\u0621-\u064a\s]/g, ' ');
  return rest.split(/\s+/).find((token) => token.length > 0) ?? null;
}

/**
 * A slot counts as a chain link when a transmission term introduces it — the
 * term may open the slot (`slot.term`) or sit in the gap before it, which is how
 * a «قال»-only link carries its term without the segmenter storing a filler.
 *
 * A bare «أن» is ambiguous: «أن جابر بن عبد الله الأنصاري، قال» continues the
 * chain, but «أن الحارث بن هشام سأل رسول الله» starts the story — the name is
 * the subject of a narrative sentence, not a transmitter. The next word decides:
 * a transmission term keeps the slot, a narrative verb rejects it.
 */
function isChainLink(slot: Slot, view: string, gap: ChainGap, nameEnd: number): boolean {
  const term = slot.term ?? (gap.term ? 'قال' : null);
  if (term === null) return false;
  if (termLookupKey(term) === BARE_AN_KEY) {
    const next = nextContentWord(view, nameEnd);
    if (next !== null && lookupTerm(next) === null) return false;
  }
  return true;
}

/**
 * The offset where the chain — and therefore the isnad — ends.
 *
 * Returns null when the record opens with something that is not a chain at all;
 * the caller then keeps the record whole and flags it.
 */
function chainEndBoundary(view: string): ChainEnd | null {
  const segmented = segmentIsnad(view);

  const events: ChainEvent[] = [];
  for (const segment of segmented.segments) {
    segment.slots.forEach((slot) => {
      events.push({ start: slot.start, kind: 'slot', slot, prophet: null });
    });
    if (segment.prophet) {
      events.push({
        start: segment.prophet.start,
        kind: 'prophet',
        slot: null,
        prophet: segment.prophet,
      });
    }
  }
  events.sort((left, right) => left.start - right.start);

  let cut: number | null = null;
  let boundary: ChainEnd['boundary'] = 'last-narrator-marker';
  let reachedProphet = false;

  for (const event of events) {
    const gap = readChainGap(view.slice(cut ?? 0, event.start));
    if (!gap.clean) break;
    // Once the chain reaches the Prophet ﷺ the report has started; only a
    // tahwil marker reopens it with another branch («… عن أنس عن النبي ﷺ ح
    // وحدثنا آدم…»). Without this, a second sanad printed inside the matn
    // («وقال عبد الأعلى عن داود…») drags the boundary to the end of the record.
    if (gap.tahwil) reachedProphet = false;
    if (reachedProphet) break;

    if (event.kind === 'prophet') {
      const prophet = event.prophet;
      // «سأل رسول الله» / «دعا النبي ﷺ» is the matn doing something *to* the
      // Prophet, not the chain reaching him: only a term hands the report over.
      if (!prophet || (prophet.term === null && !gap.term)) break;
      cut = prophet.end;
      boundary = 'prophet-marker';
      reachedProphet = true;
      continue;
    }

    const slot = event.slot;
    if (!slot) break;
    const nameEnd = chainNameEnd(view, slot);
    if (nameEnd === null) break;
    if (!isPlausibleName({ ...slot, rawName: view.slice(slot.start, nameEnd), end: nameEnd })) break;
    if (!isChainLink(slot, view, gap, nameEnd)) break;
    // After a bare speech verb only a *name* can follow: «قال أنس» is a link,
    // «يقول يوم مات المغيرة بن شعبة قام فحمد الله» is the matn being spoken.
    if (gap.filler && slotWords({ ...slot, rawName: view.slice(slot.start, nameEnd) }).length > 5) break;
    // A narrator is never the last thing in the record: something is always
    // transmitted from him. A "slot" with nothing but punctuation after it is
    // the tail of the matn that the segmenter cut into a name.
    if (countLetters(view.slice(nameEnd)) < MIN_TAIL_LETTERS) break;
    cut = nameEnd;
    boundary = 'last-narrator-marker';
  }

  return cut === null ? null : { cut, boundary };
}

/**
 * True when the print puts the word that follows in an editorial parenthesis
 * («قَالَ ـ وَهُوَ يُحَدِّثُ»): the dash is a print artefact, not a word, and it
 * marks the aside that opens the matn.
 */
function hasAsideDash(
  stripped: { map: number[] },
  original: string,
  afterTermViewIndex: number,
  window = 4,
): boolean {
  // The dash is stripped from the view, so the only place it survives is the
  // original string between the last letter of the term and the next word.
  const start = (stripped.map[afterTermViewIndex - 1] ?? 0) + 1;
  const end = stripped.map[afterTermViewIndex + window] ?? original.length;
  return /[\u0640\u2014\u2013]/.test(original.slice(start, end));
}

/** Consumes the honorifics and speech verbs that trail the chain's last link. */
function extendAttributiveTail(
  view: string,
  cut: number,
  stripped: { map: number[] },
  original: string,
): number {
  const honorificAtStart = new RegExp(`^[\\s،,.:؛"'»«]*${HONORIFIC_PHRASE.source}`);
  let at = cut;
  for (let guard = 0; guard < 12; guard += 1) {
    const rest = view.slice(at);
    const honorific = honorificAtStart.exec(rest);
    if (honorific && honorific[0].trim().length > 0) {
      at += honorific[0].length;
      continue;
    }
    const leading = SEPARATORS.exec(rest)?.[0].length ?? 0;
    const connective = CONNECTIVE_WORD.exec(rest.slice(leading));
    if (connective && connective.index === 0) {
      const termStart = at + leading;
      const termEnd = termStart + connective[0].length;
      if (hasAsideDash(stripped, original, termEnd)) break;
      at = termEnd;
      continue;
    }
    if (leading > 0) {
      at += leading;
      continue;
    }
    break;
  }
  return at;
}

export function splitHadith(input: SplitInput): SplitResult {
  const stripped = stripWithMap(input.arabicText);
  const view = stripped.text;

  const chainEnd = chainEndBoundary(view);
  let boundary: ChainEnd['boundary'] = 'prophet-marker';
  let cut: number;

  if (chainEnd === null) {
    // Nothing in the record looks like an isnad at all: keep the whole record
    // and flag it. A guess here would poison every downstream stage.
    return SplitResultSchema.parse({
      hadithId: input.hadithId,
      book: input.book,
      refNumber: input.refNumber,
      clusterId: input.clusterId,
      isnadText: trimmedOrFallback(input.arabicText),
      matnText: trimmedOrFallback(input.arabicText),
      boundary: 'prophet-marker',
      confidence: 0,
      needsReview: true,
      reasons: ['no_matn_marker'],
    });
  }

  boundary = chainEnd.boundary;
  cut = extendAttributiveTail(view, chainEnd.cut, stripped, input.arabicText);

  let isnadText = trimVerbatim(originalSlice(stripped, input.arabicText, 0, cut));
  let matnText = trimVerbatim(originalSlice(stripped, input.arabicText, cut, stripped.text.length));

  const reasons: string[] = [];

  // The file contract requires a non-empty string on both sides. A record whose
  // boundary leaves nothing on one side is still written — flagged, never
  // dropped — so the coverage report can count it.
  if (isnadText.length === 0) {
    reasons.push('empty_isnad');
    isnadText = '—';
  }
  if (matnText.length === 0) {
    reasons.push('empty_matn');
    matnText = '—';
  }
  if (isnadText.length < 30) reasons.push('short_isnad');
  if (matnText.length < 25) reasons.push('short_matn');

  // A boundary that leaves a whole clause inside the "isnad" is the M1 hard case
  // («عن عبد العزيز، قال أنس إنه ليمنعني أن أحدثكم حديثا كثيرا»). The same
  // segmenter that feeds `extract-chain` decides this, so the two stages cannot
  // disagree about where the names end.
  const structural = reviewFlags(segmentIsnad(isnadText));
  const muallaq = structural.includes('muallaq');
  if (!muallaq && !TRANSMISSION_HINT.test(view.slice(0, chainEnd.cut))) {
    reasons.push('no_transmission_term');
  }
  for (const flag of structural) {
    if (flag === 'tahwil' || flag === 'muallaq') continue;
    reasons.push(`isnad_${flag}`);
  }

  let confidence = boundary === 'prophet-marker' ? 0.96 : 0.9;
  if (reasons.includes('empty_matn')) confidence = 0;
  if (reasons.includes('short_isnad')) confidence = Math.min(confidence, 0.6);
  if (reasons.includes('short_matn')) confidence = Math.min(confidence, 0.7);
  if (reasons.includes('marker_late')) confidence = Math.min(confidence, 0.65);
  if (reasons.includes('no_transmission_term')) confidence = Math.min(confidence, 0.7);
  if (reasons.some((reason) => reason.startsWith('isnad_'))) confidence = Math.min(confidence, 0.55);

  const uniqueReasons = [...new Set(reasons)];

  return SplitResultSchema.parse({
    hadithId: input.hadithId,
    book: input.book,
    refNumber: input.refNumber,
    clusterId: input.clusterId,
    isnadText,
    matnText,
    boundary,
    confidence: Math.round(confidence * 100) / 100,
    needsReview: uniqueReasons.length > 0,
    reasons: uniqueReasons,
  });
}

function trimmedOrFallback(text: string): string {
  const trimmed = trimVerbatim(text);
  return trimmed.length > 0 ? trimmed : '—';
}

/**
 * Matn-opening words. A slot that starts with one of these is the beginning of
 * the report, not a narrator, even though the segmenter cut a token run there.
 */
const MATN_OPENERS = new Set([
  'قالوا',
  'قلنا',
  'قلت',
  'قال',
  'قالت',
  'يا',
  'إن',
  'أن',
  'إذا',
  'كان',
  'فقال',
  'وهو',
  'أنا',
  'كنا',
  'كنت',
  'من',
  'ما',
  'لا',
  'بينا',
  'بينما',
  'خرجنا',
  'خرجت',
  'دخلنا',
  'دخلت',
  'فقلت',
  'فقلنا',
  'لما',
  'يوم',
  'بينما',
  'بينا',
  'وجد',
  'وجدت',
  'بهذا',
  'بمثله',
  'بمثل',
  'قدم',
  'قدمت',
  'جاء',
  'جاءت',
  'سمعنا', 
  'فقام',
  'فجاء',
  'رأيت',
  'سمعت',
  'سألت',
  'أنا',
  'نحن',
  'هو',
  'هي',
  'هم',
]);

function slotWords(slot: Slot): string[] {
  return stripDiacritics(slot.rawName)
    .split(/\s+/)
    .map((word) => word.replace(/[^\u0621-\u064a]/g, ''))
    .filter(Boolean);
}

/**
 * A slot that can be a narrator name: short, no clause word, not a matn opener.
 * Long or verb-first slots are the matn that the segmenter cut into a "name".
 */
function isPlausibleName(slot: Slot): boolean {
  if (slot.flags.length > 0) return false;
  // A Quranic brace or a bracket means the slot is a clause the segmenter cut
  // into a "name" («ابن عباس، في قوله تعالى {لا تحرك به لسانك}»).
  if (/[{}()]/.test(slot.rawName)) return false;
  const words = slotWords(slot);
  if (words.length === 0 || words.length > NAME_MAX_WORDS) return false;
  if (MATN_OPENERS.has(words[0]!)) return false;
  if (words.some((word) => CLAUSE_WORD_SET.has(word))) return false;
  // «خرجنا مع رسول الله» is a matn, not a name: the Prophet is never a slot.
  if (words.some((word) => word === 'رسول' || word === 'النبي' || word === 'النبيّ')) {
    return false;
  }
  return true;
}



interface SliceRecord {
  hadithId: string;
  book: 'bukhari' | 'muslim';
  refNumber: number;
  clusterId: number;
}

interface RawFile {
  records: Array<{ id: string; arabicText: string }>;
}

export interface SplitIsnadOptions {
  /** Raw edition produced by `ingest`. */
  rawPath?: string;
  /** Slice produced by `ingest`. */
  slicePath?: string;
  outputPath?: string;
  reviewPath?: string;
}

/** CLI entry: reads the curated slice, writes one JSONL row per hadith. */
export async function splitIsnad(options: SplitIsnadOptions = {}): Promise<SplitResult[]> {
  const raw = await readJson<RawFile>(options.rawPath ?? paths.rawBukhari);
  const texts = new Map(raw.records.map((record) => [record.id, record.arabicText]));

  const slice = await readJson<{ records: SliceRecord[] }>(options.slicePath ?? paths.sliceOut);
  const results = slice.records.map((record) => {
    const arabicText = texts.get(record.hadithId);
    if (!arabicText) throw new Error(`${record.hadithId} is missing from the raw file`);
    return splitHadith({ ...record, arabicText });
  });

  await writeJsonl(options.outputPath ?? paths.split, results);
  await writeJson(options.reviewPath ?? paths.splitReview, {
    total: results.length,
    flagged: results.filter((result) => result.needsReview).length,
    rows: results
      .filter((result) => result.needsReview)
      .map((result) => ({
        refNumber: result.refNumber,
        confidence: result.confidence,
        reasons: result.reasons,
      })),
  });

  return results;
}

export interface SplitCorpusOptions {
  corpusPath?: string;
  outputPath?: string;
  reviewPath?: string;
  force?: boolean;
}

/**
 * M2 full-corpus split: every ingested hadith of both books, no curated slice.
 *
 * Same `splitHadith` rules as the M1 slice; the only difference is `clusterId:
 * null`, because matn clustering is M4 and a corpus row has no cluster yet.
 * Runs inside the stage harness, so the output carries a manifest with the
 * input hash, the lexicon version and the flag counts by reason.
 */
export async function splitCorpus(options: SplitCorpusOptions = {}): Promise<SplitResult[]> {
  const corpusPath = options.corpusPath ?? paths.corpus;
  const corpus = await readJsonlValidated(corpusPath, RawHadithSchema);

  const { rows } = await runStage<SplitResult>({
    stage: 'split-corpus',
    inputs: [corpusPath],
    output: options.outputPath ?? paths.splitCorpus,
    params: { lexiconVersion: TERM_LEXICON_VERSION, splitterVersion: SPLITTER_VERSION },
    schema: SplitResultSchema,
    force: options.force,
    produce: async () =>
      corpus.map((record) =>
        splitHadith({
          hadithId: record.id,
          book: record.book,
          refNumber: record.refNumber,
          clusterId: null,
          arabicText: record.arabicText,
        }),
      ),
    counts: (results) => {
      const counts: Record<string, number> = {
        rows: results.length,
        bukhari: results.filter((result) => result.book === 'bukhari').length,
        muslim: results.filter((result) => result.book === 'muslim').length,
        flagged: results.filter((result) => result.needsReview).length,
        clean: results.filter((result) => !result.needsReview).length,
      };
      for (const result of results) {
        for (const reason of result.reasons) {
          counts[`reason:${reason}`] = (counts[`reason:${reason}`] ?? 0) + 1;
        }
      }
      return counts;
    },
  });

  const byReason: Record<string, number> = {};
  for (const result of rows) {
    for (const reason of result.reasons) {
      byReason[reason] = (byReason[reason] ?? 0) + 1;
    }
  }

  await writeJson(options.reviewPath ?? `${paths.splitCorpus}.needs-review.json`, {
    generatedAt: new Date().toISOString(),
    total: rows.length,
    flagged: rows.filter((result) => result.needsReview).length,
    byReason,
    perBook: {
      bukhari: {
        total: rows.filter((row) => row.book === 'bukhari').length,
        flagged: rows.filter((row) => row.book === 'bukhari' && row.needsReview).length,
      },
      muslim: {
        total: rows.filter((row) => row.book === 'muslim').length,
        flagged: rows.filter((row) => row.book === 'muslim' && row.needsReview).length,
      },
    },
    rows: rows
      .filter((result) => result.needsReview)
      .map((result) => ({
        hadithId: result.hadithId,
        refNumber: result.refNumber,
        confidence: result.confidence,
        reasons: result.reasons,
      })),
  });

  return rows;
}

async function main(): Promise<void> {
  if (process.argv.includes('--corpus')) {
    const results = await splitCorpus();
    const flagged = results.filter((result) => result.needsReview).length;
    console.log(`split-isnad: corpus ${results.length} hadiths, ${flagged} flagged for review`);
    return;
  }

  const results = await splitIsnad();
  const flagged = results.filter((result) => result.needsReview);
  console.log(`split-isnad: ${results.length} hadiths, ${flagged.length} flagged for review`);
  for (const row of flagged) {
    console.log(`  ref ${row.refNumber}: ${row.reasons.join(', ')} (confidence ${row.confidence})`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
