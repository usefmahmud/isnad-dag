import { pathToFileURL } from 'node:url';

import { type SplitResult, SplitResultSchema } from '@isnad/shared';

import { originalSlice, stripWithMap, trimVerbatim } from './lib/arabic';
import { readJson, writeJson, writeJsonl } from './lib/io';
import { paths } from './lib/paths';
import { reviewFlags, segmentIsnad } from './lib/segment';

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
 */

/** Phrases that end the isnad. Earliest match wins. */
const MATN_MARKERS: readonly RegExp[] = [
  /(?:قال|قالت|يقول|تقول|سمعت|سمع)\s+رسول\s+الله/,
  /(?:قال|قالت|يقول|تقول)\s+النبي/,
  /عن\s+رسول\s+الله/,
  /عن\s+النبي/,
  /(?<!\S)[أا]ن\s+رسول\s+الله/,
  /(?<!\S)[أا]ن\s+النبي/,
  /سمعت\s+النبي/,
  /(?:قال|قالت|يقول|تقول)\s+كان\s+(?:النبي|رسول\s+الله)/,
  /(?<!\S)كان\s+(?:النبي|رسول\s+الله)/,
];

/** Honorifics that belong to the isnad, not to the matn. */
const HONORIFIC =
  /^\s*(?:صلى\s+الله\s+عليه\s+وسلم|صلى\s+الله\s+عليه\s+و\s*سلم|عليه\s+السلام|عليه\s+الصلاة\s+والسلام|ﷺ)/;

/** Connectives that sit between the honorific and the words themselves. */
const CONNECTIVE = /^[\s،,:.؛]*(?:(?:يقول|تقول|قال|قالت|أنه|أن)\s*[:،]?\s*)+/;

export const SAMA_TERMS = /^(?:حدثنا|حدثني|أخبرنا|أخبرني|أنبأنا|أنبأني|نبأنا|نبأني|سمعت|سمع|سمعنا)$/;

export const TRANSMISSION_HINT = /(?:حدثنا|حدثني|أخبرنا|أخبرني|أنبأنا|سمعت|عن)/;

export interface SplitInput {
  hadithId: string;
  book: 'bukhari' | 'muslim';
  refNumber: number;
  clusterId: number;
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

  if (!best) {
    // No marker at all: keep the whole record and flag it. A guess here would
    // poison every downstream stage.
    return SplitResultSchema.parse({
      hadithId: input.hadithId,
      book: input.book,
      refNumber: input.refNumber,
      clusterId: input.clusterId,
      isnadText: trimmedOrFallback(input.arabicText),
      matnText: trimmedOrFallback(input.arabicText),
      confidence: 0,
      needsReview: true,
      reasons: ['no_matn_marker'],
    });
  }

  let cut = best.end;
  const honorific = HONORIFIC.exec(view.slice(cut));
  if (honorific) cut += honorific[0].length;
  const connective = CONNECTIVE.exec(view.slice(cut));
  if (connective) cut += connective[0].length;

  const isnadText = trimVerbatim(originalSlice(stripped, input.arabicText, 0, cut));
  const matnText = trimVerbatim(
    originalSlice(stripped, input.arabicText, cut, stripped.text.length),
  );

  const reasons: string[] = [];

  if (matnText.length === 0) reasons.push('empty_matn');
  if (isnadText.length < 30) reasons.push('short_isnad');
  if (matnText.length < 25) reasons.push('short_matn');
  if (best.start / view.length > 0.7) reasons.push('marker_late');

  // A boundary that leaves a whole clause inside the "isnad" is the M1 hard case
  // («عن عبد العزيز، قال أنس إنه ليمنعني أن أحدثكم حديثا كثيرا»). The same
  // segmenter that feeds `extract-chain` decides this, so the two stages cannot
  // disagree about where the names end.
  const structural = reviewFlags(segmentIsnad(isnadText));
  const muallaq = structural.includes('muallaq');
  if (!muallaq && !TRANSMISSION_HINT.test(view.slice(0, best.start))) {
    reasons.push('no_transmission_term');
  }
  for (const flag of structural) {
    if (flag === 'tahwil' || flag === 'muallaq') continue;
    reasons.push(`isnad_${flag}`);
  }

  let confidence = 0.96;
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
    confidence: Math.round(confidence * 100) / 100,
    needsReview: uniqueReasons.length > 0,
    reasons: uniqueReasons,
  });
}

function trimmedOrFallback(text: string): string {
  const trimmed = trimVerbatim(text);
  return trimmed.length > 0 ? trimmed : '—';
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

async function main(): Promise<void> {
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
