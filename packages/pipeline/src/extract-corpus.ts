import { pathToFileURL } from 'node:url';

import { type ChainKind, type ChainRecord, ChainRecordSchema, type SplitResult, SplitResultSchema } from '@isnad/shared';

import { readJson, writeJson } from './lib/io';
import { paths } from './lib/paths';
import { readJsonlValidated, runStage } from './lib/stage';
import { chainsFromSplit, type ChainOverride, type OverrideFile } from './extract-chain';

/**
 * M2, stage C — chains over the full corpus.
 *
 * Same rules as the M1 slice (`chainsFromSplit`), with one policy difference:
 * the slice **refuses** to write a chain for a flagged record until a reviewed
 * override exists (D12), because the slice is a reviewed artefact. The corpus
 * cannot stop on 1,800 records — instead every record produces its chains with
 * `needsReview` inherited, the flags are carried into `notes`, and the review
 * file counts them so the LLM queue (stage D) can work on exactly those rows.
 *
 * Overrides still win, matched on `book:refNumber` so a Bukhari 108 cannot
 * collide with a Muslim 108.
 */

export interface ExtractCorpusOptions {
  splitPath?: string;
  outputPath?: string;
  reviewPath?: string;
  overridesPath?: string;
  force?: boolean;
}

export async function extractCorpus(options: ExtractCorpusOptions = {}): Promise<ChainRecord[]> {
  const splitPath = options.splitPath ?? paths.splitCorpus;
  const split = await readJsonlValidated(splitPath, SplitResultSchema);

  let overrides: ChainOverride[] = [];
  try {
    overrides = (await readJson<OverrideFile>(options.overridesPath ?? paths.chainOverrides)).overrides;
  } catch {
    overrides = [];
  }
  const byRef = new Map(overrides.map((override) => [override.refNumber, override]));

  const { rows } = await runStage<ChainRecord>({
    stage: 'extract-corpus',
    inputs: [splitPath],
    output: options.outputPath ?? paths.chainsCorpus,
    params: { extractor: 'rules', rulesVersion: 1 },
    schema: ChainRecordSchema,
    force: options.force,
    produce: async (): Promise<ChainRecord[]> =>
      split.flatMap((row: SplitResult): ChainRecord[] => {
        // Slice overrides were keyed by refNumber for Bukhari only; the corpus is
        // book-aware, so an override is applied to Bukhari rows and left alone
        // everywhere else (M1 overrides predate the second book).
        const override = row.book === 'bukhari' ? byRef.get(row.refNumber) : undefined;
        if (override) {
          return chainsFromSplit(row).map((chain) => ({
            ...chain,
            notes: [...chain.notes, 'slice_override_present'],
          }));
        }
        return chainsFromSplit(row);
      }),
    counts: (chains) => {
      const counts: Record<string, number> = {
        chains: chains.length,
        rows: chains.length,
        flagged: chains.filter((chain) => chain.needsReview).length,
        records: new Set(chains.map((chain) => chain.hadithId)).size,
      };
      for (const kind of ['main', 'tahwil', 'muallaq', 'mursal'] as ChainKind[]) {
        counts[`kind:${kind}`] = chains.filter((chain) => chain.kind === kind).length;
      }
      counts['book:bukhari'] = chains.filter((chain) => chain.book === 'bukhari').length;
      counts['book:muslim'] = chains.filter((chain) => chain.book === 'muslim').length;
      return counts;
    },
  });

  const byKind: Record<string, number> = {};
  const byNote: Record<string, number> = {};
  for (const chain of rows) {
    byKind[chain.kind] = (byKind[chain.kind] ?? 0) + 1;
    for (const note of chain.notes) {
      const key = note.replace(/:.*$/, '');
      byNote[key] = (byNote[key] ?? 0) + 1;
    }
  }

  await writeJson(options.reviewPath ?? `${paths.chainsCorpus}.needs-review.json`, {
    generatedAt: new Date().toISOString(),
    chains: rows.length,
    records: new Set(rows.map((row) => row.hadithId)).size,
    flagged: rows.filter((row) => row.needsReview).length,
    byKind,
    byNote,
    links: rows.reduce((sum, row) => sum + row.links.length, 0),
  });

  return rows;
}

async function main(): Promise<void> {
  const chains = await extractCorpus();
  const records = new Set(chains.map((chain) => chain.hadithId)).size;
  const flagged = chains.filter((chain) => chain.needsReview).length;
  console.log(
    `extract-corpus: ${chains.length} chains over ${records} records, ${flagged} flagged`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
