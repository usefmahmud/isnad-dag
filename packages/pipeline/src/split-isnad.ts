import { pathToFileURL } from 'node:url';

import {
  MATN_START_REGEXPS,
  RawHadithSchema,
  type SplitResult,
  SplitResultSchema,
  CLAUSE_WORDS,
  SAMA_SURFACES,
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
 * The splitter looks for the clause that hands the report to the Prophet ﷺ and
 * cuts right after it, so `isnadText` ends with «قال رسول الله ﷺ» and
 * `matnText` starts with what he said.
 *
 * Cases the rules are not sure about are written with `needsReview: true` and a
 * machine-readable reason — never silently guessed at. M2 replaces those flags
 * with an LLM pass; in M1 the owner sees them.
 *
 * The marker list itself lives in `@isnad/shared` (terms.ts) so this stage and
 * the segmenter cannot disagree about where the isnad ends.
 */

/** Phrases that end the isnad. Earliest match wins. */
const MATN_MARKERS: readonly RegExp[] = MATN_START_REGEXPS;

/** Honorifics that belong to the isnad, not to the matn. */
const HONORIFIC =
  /^\s*(?:صلى\s+الله\s+عليه\s+وسلم|صلى\s+الله\s+عليه\s+و\s*سلم|عليه\s+السلام|عليه\s+الصلاة\s+والسلام|ﷺ)/;

/** A narrator's honour formula that trails the last name and belongs to the isnad. */
const NARRATOR_HONORIFIC =
  /^\s*(?:رض[يى]\s+الله\s+عن(?:ه|هما|هم|ها|هن)|رحمه\s+الله|رحمها\s+الله|عليه\s+السلام)(?=\s|$)/;

/** Connectives that sit between the honorific and the words themselves. */
const CONNECTIVE =
  /^[\s،,:.؛]*(?:(?:يقول|تقول|قال|قالت|أنه|أن)(?=\s|[:،]|$)\s*[:،]?\s*)+/;

export const SAMA_TERMS = new RegExp(`^(?:${SAMA_SURFACES.join('|')})$`);

/** Bumped whenever the split rules change; part of the stage manifest params. */
export const SPLITTER_VERSION = 8;
const CLAUSE_WORD_SET = new Set(CLAUSE_WORDS);

export const TRANSMISSION_HINT = /(?:حدثنا|حدثني|أخبرنا|أخبرني|أنبأنا|سمعت|عن)/;

export interface SplitInput {
  hadithId: string;
  book: 'bukhari' | 'muslim';
  refNumber: number;
  /** Null for the full corpus: clustering is M4. */
  clusterId: number | null;
  arabicText: string;
}

export function splitHadith(input: SplitInput): SplitResult {
  const stripped = stripWithMap(input.arabicText);
  const view = stripped.text;

  const markers: Array<{ start: number; end: number }> = [];
  for (const marker of MATN_MARKERS) {
    const pattern = new RegExp(marker.source, 'g');
    for (let match = pattern.exec(view); match !== null; match = pattern.exec(view)) {
      markers.push({ start: match.index, end: match.index + match[0].length });
    }
  }

  // In a tahwil record the marker at the end of the first branch is not the end
  // of the isnad: «… عن أنس، عن النبي ﷺ ح وحدثنا آدم … قال قال النبي ﷺ …».
  // When a branch marker exists, only markers after the last one count.
  const tahwilPositions = [...view.matchAll(/(?:^|\s)ح(?=\s|$)/g)].map(
    (match) => (match.index ?? 0) + match[0].length,
  );
  const lastTahwil = tahwilPositions.length > 0 ? Math.max(...tahwilPositions) : -1;
  const afterTahwil = markers.filter((marker) => marker.start > lastTahwil);
  const candidates = afterTahwil.length > 0 ? afterTahwil : markers;

  let best: { start: number; end: number } | null = null;
  for (const marker of candidates) {
    if (best === null || marker.start < best.start) best = marker;
  }

  // Not every report names the Prophet explicitly. «… عن أبي موسى رضي الله عنه
  // قال قالوا يا رسول الله…» and «… أن رجلا سأل النبي ﷺ» are the two large
  // families: the isnad ends with the last narrator, and the matn is whatever
  // follows him. Falling back to the last *plausible* narrator slot is a rule,
  // not a guess: the segmenter produced that slot, and a slot that looks like a
  // clause (verb first, too many words, an embedded link particle) is rejected.
  let boundary: 'prophet-marker' | 'last-narrator-marker' = 'prophet-marker';
  let cut: number;
  if (best) {
    cut = best.end;
  } else {
    const fallback = lastNarratorBoundary(view);
    if (fallback === null) {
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
    cut = fallback;
    boundary = 'last-narrator-marker';
  }

  cut = trimToFirstNonNameSlot(view, cut);

  const honorific = HONORIFIC.exec(view.slice(cut));
  if (honorific) cut += honorific[0].length;
  if (boundary === 'last-narrator-marker') {
    const narratorHonorific = NARRATOR_HONORIFIC.exec(view.slice(cut));
    if (narratorHonorific) cut += narratorHonorific[0].length;
  }
  const connective = CONNECTIVE.exec(view.slice(cut));
  if (connective) cut += connective[0].length;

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
  if (best && best.start / view.length > 0.7) reasons.push('marker_late');

  // A boundary that leaves a whole clause inside the "isnad" is the M1 hard case
  // («عن عبد العزيز، قال أنس إنه ليمنعني أن أحدثكم حديثا كثيرا»). The same
  // segmenter that feeds `extract-chain` decides this, so the two stages cannot
  // disagree about where the names end.
  const structural = reviewFlags(segmentIsnad(isnadText));
  const muallaq = structural.includes('muallaq');
  if (!muallaq && best && !TRANSMISSION_HINT.test(view.slice(0, best.start))) {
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
  const words = slotWords(slot);
  if (words.length === 0 || words.length > 8) return false;
  if (MATN_OPENERS.has(words[0]!)) return false;
  if (words.some((word) => CLAUSE_WORD_SET.has(word))) return false;
  // «خرجنا مع رسول الله» is a matn, not a name: the Prophet is never a slot.
  if (words.some((word) => word === 'رسول' || word === 'النبي' || word === 'النبيّ')) {
    return false;
  }
  return true;
}



/**
 * The offset where the last plausible narrator slot ends, for reports that never
 * name the Prophet ﷺ («… عن أبي موسى رضي الله عنه قال قالوا يا رسول الله…»).
 *
 * Reuses the same segmenter `extract-chain` runs, so the splitter and the chain
 * stage agree on where a name ends. Returns null when no slot looks like a name,
 * which is the signal to keep the whole record flagged.
 */
function lastNarratorBoundary(view: string): number | null {
  const slots = segmentIsnad(view).segments.flatMap((segment) => segment.slots);

  let last: number | null = null;
  for (const slot of slots) {
    if (isPlausibleName(slot) && slot.end < view.length - 20) last = slot.end;
  }
  return last;
}

/**
 * Where the clause that owns this slot begins: the introducing term when there
 * is one («… قال أنس، إنه ليمنعني…» starts the matn at «إنه», not at
 * «ليمنعني»), otherwise the slot itself.
 */
function cutBeforeSlot(view: string, slot: Slot): number {
  if (slot.term !== null) {
    // The stored term is the canonical form; the text may carry another surface
    // («إنه» where the table says «أنه»), so match by lookup key, not by string.
    const wanted = termLookupKey(slot.term);
    const windowStart = Math.max(0, slot.start - 40);
    const window = view.slice(windowStart, slot.start);
    const tokens = [...window.matchAll(/\S+/g)];
    for (let index = tokens.length - 1; index >= 0; index -= 1) {
      const token = tokens[index]!;
      if (termLookupKey(token[0]) === wanted) return windowStart + (token.index ?? 0);
    }
  }
  return slot.start;
}

/**
 * The first slot inside the chosen isnad that cannot be a name marks where the
 * matn actually starts. Without this trim, «عائشة أم المؤمنين، أنها قالت أول ما
 * بدئ…» keeps a paragraph inside the isnad and flags the whole row.
 */
function trimToFirstNonNameSlot(view: string, cut: number): number {
  const slots = segmentIsnad(view).segments.flatMap((segment) => segment.slots);
  for (const [index, slot] of slots.entries()) {
    if (slot.start >= cut) break;
    if (index === 0) continue;
    if (!isPlausibleName(slot)) {
      return Math.max(1, cutBeforeSlot(view, slot));
    }
  }
  return cut;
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
