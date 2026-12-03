import { pathToFileURL } from 'node:url';

import {
  type ChainKind,
  type ChainRecord,
  ChainRecordSchema,
  type ExtractedLink,
  type SplitResult,
  SAMA_SURFACES,
} from '@isnad/shared';

import { readJson, readJsonl, writeJson, writeJsonl } from './lib/io';
import { paths } from './lib/paths';
import { stripDiacritics } from './lib/arabic';
import { expandCollective, segmentIsnad } from './lib/segment';

/**
 * Phase 1, stage 3 — chains of narrators.
 *
 * M1 runs the deterministic segmenter (`lib/segment.ts`); there is no LLM call
 * yet. That is deliberate: the point of the slice is to see exactly where rules
 * are good enough and where they are not, before an LLM is allowed to smooth
 * anything over.
 *
 * `raw_name` is a verbatim slice, diacritics included (decisions.md D4). The
 * manual half of this stage lives in `data/curated/chain-overrides.json`: a
 * reviewed correction replaces the rules output for that record and is marked
 * `origin: 'manual'`, so a reviewer can always tell which rows were fixed by
 * hand.
 */

export interface ChainOverride {
  refNumber: number;
  reason: string;
  chains: Array<{
    kind: ChainKind;
    links: Array<{ rawName: string; transmissionTerm: string | null }>;
  }>;
}

export interface OverrideFile {
  overrides: ChainOverride[];
}

/**
 * A pure `عن` chain that reaches the Prophet with no hearing verb anywhere is
 * the classical mursal shape. It is a *candidate*: without the rijal table (M3)
 * the tool cannot know whether the last narrator is a Companion, so the chain
 * is written as `mursal` and flagged — never asserted.
 */
const SAMA_PATTERN = new RegExp(`(?:${SAMA_SURFACES.join('|')})`);

function looksMursal(isnadText: string): boolean {
  const hasSama = SAMA_PATTERN.test(stripDiacritics(isnadText));
  if (hasSama) return false;
  return /(?:عن|أن)\s+(?:النبي|رسول\s+الله)/.test(stripDiacritics(isnadText));
}

export function chainsFromSplit(split: SplitResult): ChainRecord[] {
  const segmented = expandCollective(segmentIsnad(split.isnadText));
  const hasTahwil = segmented.segments.length > 1;
  const kindBase: ChainKind = hasTahwil ? 'tahwil' : 'main';
  const mursal = looksMursal(split.isnadText);

  return segmented.segments.map((segment, branchIndex) => {
    const links: ExtractedLink[] = segment.slots.map((slot, position) => ({
      position,
      rawName: slot.rawName,
      transmissionTerm: slot.term,
      needsReview: slot.flags.length > 0,
    }));

    const notes = [
      ...segmented.notes,
      ...segment.slots.flatMap((slot, index) =>
        slot.flags.map((flag) => `slot ${index}: ${flag}`),
      ),
      ...(mursal ? ['mursal_candidate'] : []),
      ...(segment.reachesProphet ? [] : ['prophet_not_named']),
    ];
    const flagged =
      segment.slots.some((slot) => slot.flags.length > 0) || segment.slots.length === 0;

    const kind: ChainKind = !segment.startsWithSama
      ? 'muallaq'
      : mursal
        ? 'mursal'
        : kindBase;

    return ChainRecordSchema.parse({
      hadithId: split.hadithId,
      book: split.book,
      refNumber: split.refNumber,
      clusterId: split.clusterId,
      kind,
      links: links.length > 0 ? links : [{ position: 0, rawName: '—', transmissionTerm: null }],
      confidence: flagged ? Math.min(split.confidence, 0.55) : split.confidence,
      needsReview: flagged || split.needsReview || mursal,
      notes: [...new Set(notes)],
      origin: 'rules',
      groupId: split.hadithId,
      branchIndex,
      branchCount: segmented.segments.length,
    });
  });
}

export function applyOverride(split: SplitResult, override: ChainOverride): ChainRecord[] {
  return override.chains.map((chain) =>
    ChainRecordSchema.parse({
      hadithId: split.hadithId,
      book: split.book,
      refNumber: split.refNumber,
      clusterId: split.clusterId,
      kind: chain.kind,
      links: chain.links.map((link, position) => ({
        position,
        rawName: link.rawName,
        transmissionTerm: link.transmissionTerm,
        needsReview: false,
      })),
      confidence: split.confidence,
      needsReview: false,
      notes: [`manual: ${override.reason}`],
      origin: 'manual',
    }),
  );
}

export interface ExtractChainOptions {
  /** JSONL produced by `split-isnad`. */
  inputPath?: string;
  /** Reviewed corrections; absent file simply means "no overrides". */
  overridesPath?: string;
  outputPath?: string;
  reviewPath?: string;
}

export async function extractChain(options: ExtractChainOptions = {}): Promise<ChainRecord[]> {
  const split = await readJsonl<SplitResult>(options.inputPath ?? paths.split);

  let overrides: ChainOverride[] = [];
  try {
    overrides = (await readJson<OverrideFile>(options.overridesPath ?? paths.chainOverrides))
      .overrides;
  } catch {
    overrides = [];
  }

  const byRef = new Map(overrides.map((override) => [override.refNumber, override]));

  const chains = split.flatMap((row) => {
    const override = byRef.get(row.refNumber);
    if (override) return applyOverride(row, override);
    if (row.needsReview) {
      // Rules failed and nobody has reviewed this row yet. Refuse rather than
      // write a chain the tool itself does not trust.
      throw new Error(
        `extract-chain: ref ${row.refNumber} needs review (${row.reasons.join(', ')}) — ` +
          'add an override in data/curated/chain-overrides.json',
      );
    }
    return chainsFromSplit(row);
  });

  const outputPath = options.outputPath ?? paths.chains;
  await writeJsonl(outputPath, chains);
  await writeJson(options.reviewPath ?? paths.chainsReview, {
    chains: chains.length,
    manual: chains.filter((chain) => chain.origin === 'manual').length,
    flagged: chains
      .filter((chain) => chain.needsReview)
      .map((chain) => ({ refNumber: chain.refNumber, kind: chain.kind, notes: chain.notes })),
    overrides: overrides.map((override) => ({
      refNumber: override.refNumber,
      reason: override.reason,
    })),
  });

  return chains;
}

async function main(): Promise<void> {
  const chains = await extractChain();
  const refs = new Set(chains.map((chain) => chain.refNumber));
  const manual = chains.filter((chain) => chain.origin === 'manual').length;
  const flagged = chains.filter((chain) => chain.needsReview).length;

  console.log(
    `extract-chain: ${chains.length} chains over ${refs.size} hadiths ` +
      `(${manual} manually corrected, ${flagged} still flagged)`,
  );
  for (const chain of chains) {
    console.log(
      `  ref ${chain.refNumber} [${chain.kind}] ` +
        chain.links.map((link) => `${link.transmissionTerm ?? '—'} ${link.rawName}`).join(' ← '),
    );
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
