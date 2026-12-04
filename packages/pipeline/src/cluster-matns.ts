import { resolve } from 'node:path';

import { z } from 'zod';

import {
  type Book,
  type ClusterFile,
  ClusterFileSchema,
  type SplitResult,
  SplitResultSchema,
} from '@isnad/shared';
import { normalizeMatnKey, normalizeNameKey } from '@isnad/shared';

import {
  type ChainPath,
  type MatnInput,
  DEFAULT_CLUSTER_PARAMS,
  assembleClusters,
  clusterDigest,
} from './lib/cluster/assemble';
import { runJsonStage } from './lib/cluster/json-stage';
import { writeJson } from './lib/io';
import { readJsonlValidated } from './lib/stage';
import { outDir, paths } from './lib/paths';

/**
 * `cluster:matns` — M4.1/M4.3, rules only.
 *
 * Inputs: `data/out/split.jsonl` (the matn of every record) and
 * `data/out/chains-llm.jsonl` (the chains, for the DEF-06 path count). Output:
 * `data/out/clusters.json`.
 *
 * There is **no model in this stage** and no field it writes can express a
 * grading (D7, D13): the labels are `identical` / `near` / `variant` and the
 * counts are text statistics. The stage manifest records `llmCalls: 0`; the M4
 * gate reads that field.
 */

/** One chain row of `chains-llm.jsonl` — only the fields M4 reads. */
const ChainRowSchema = z
  .object({
    hadithId: z.string().min(1),
    branchIndex: z.number().int().nonnegative(),
    links: z
      .array(z.object({ rawName: z.string().min(1) }).passthrough())
      .min(1),
  })
  .passthrough();

const StageParams = {
  ...DEFAULT_CLUSTER_PARAMS,
  /** Bump when the assembly rules change; part of the manifest params. */
  clusterVersion: 1,
  keyVersion: 1,
};

/**
 * The path identity M4 uses: the ordered sequence of *normalised* narrator names.
 * DEF-06 defines a path on `narrator_id`; M3's ids are not in this artifact yet,
 * so the sequence of name keys is the stand-in. Two chains that print the same
 * names in the same order are one path; when M3 lands, the same function reads
 * `narratorId` and the counts are recomputed from `chains-linked.jsonl`.
 */
function chainSequenceKey(links: readonly { rawName: string }[]): string {
  return links.map((link) => normalizeNameKey(link.rawName)).join('>');
}

export interface EmptyMatnRow {
  hadithId: string;
  book: Book;
  refNumber: number;
  matnText: string;
}

export async function buildClusters(): Promise<{
  file: ClusterFile;
  records: number;
  chains: number;
  emptyMatn: EmptyMatnRow[];
}> {
  const splitRows = await readJsonlValidated<SplitResult>(paths.splitCorpus, SplitResultSchema);
  const chainRows = await readJsonlValidated(paths.chainsLlm, ChainRowSchema);

  const chainsByHadith = new Map<string, ChainPath[]>();
  for (const row of chainRows) {
    const sequenceKey = chainSequenceKey(row.links);
    const list = chainsByHadith.get(row.hadithId);
    const entry: ChainPath = { hadithId: row.hadithId, branchIndex: row.branchIndex, sequenceKey };
    if (list) list.push(entry);
    else chainsByHadith.set(row.hadithId, [entry]);
  }

  const records: MatnInput[] = splitRows.map((row) => ({
    hadithId: row.hadithId,
    book: row.book as Book,
    refNumber: row.refNumber,
    matnText: row.matnText,
  }));

  // A matn that normalises to nothing («—», an editorial dash left behind by the
  // boundary) carries no text to compare. It is excluded from the partition and
  // written to the review file by the caller — never merged into a cluster where
  // its empty key would make it «identical» to every other empty matn.
  const clusterable = records.filter((record) => normalizeMatnKey(record.matnText).length > 0);
  const emptyMatn = records.filter((record) => normalizeMatnKey(record.matnText).length === 0);

  const result = assembleClusters(clusterable, chainsByHadith, DEFAULT_CLUSTER_PARAMS);

  const file: ClusterFile = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    params: StageParams,
    partitionDigest: clusterDigest(result.clusters),
    stats: result.stats,
    clusters: result.clusters,
  };

  // The `no_isnad` records have no chain row; their path count is 0 and the
  // report says so rather than hiding them (DEF-06: an unresolved path is still
  // counted, and here the path was never extracted).
  if (result.recordsWithoutChain > 6) {
    throw new Error(
      `cluster:matns — ${result.recordsWithoutChain} records have no chain row; expected at most the 6 known no_isnad records`,
    );
  }

  return {
    file,
    records: clusterable.length,
    chains: chainRows.length,
    emptyMatn: emptyMatn.map((record) => ({
      hadithId: record.hadithId,
      book: record.book,
      refNumber: record.refNumber,
      matnText: record.matnText,
    })),
  };
}

async function main(): Promise<void> {
  const force = process.argv.includes('--force');
  const started = Date.now();
  let emptyMatn: EmptyMatnRow[] = [];
  const { manifest, value, reused } = await runJsonStage<ClusterFile>({
    stage: 'matn-clusters',
    inputs: [paths.splitCorpus, paths.chainsLlm],
    output: resolve(outDir, 'clusters.json'),
    params: StageParams,
    schema: ClusterFileSchema,
    force,
    llmCalls: 0,
    counts: (file) => ({
      records: file.stats.records,
      clusters: file.stats.clusters,
      identical: file.stats.identical,
      near: file.stats.near,
      variant: file.stats.variant,
      singletons: file.stats.singletons,
      shortSingleton: file.stats.shortSingleton,
      largestCluster: file.stats.largestCluster,
    }),
    produce: async () => {
      const built = await buildClusters();
      emptyMatn = built.emptyMatn;
      return built.file;
    },
  });

  if (!reused && emptyMatn.length > 0) {
    await writeJson(resolve(outDir, 'clusters.review.json'), {
      generatedAt: new Date().toISOString(),
      stage: 'cluster:matns',
      reason: 'matn normalises to an empty key — nothing to compare (editorial dash or punctuation only)',
      count: emptyMatn.length,
      rows: emptyMatn,
    });
  }

  const { stats } = value;
  console.log(
    `cluster:matns — ${reused ? 'reused' : 'wrote'} ${manifest.output?.path} in ${Date.now() - started} ms`,
  );
  console.log(
    `  records ${stats.records} → clusters ${stats.clusters} ` +
      `(identical ${stats.identical}, near ${stats.near}, variant ${stats.variant}, ` +
      `singletons ${stats.singletons}, of which short ${stats.shortSingleton})`,
  );
  console.log(
    `  largest cluster ${stats.largestCluster}, mean members ${stats.meanMembers}, mean paths ${stats.meanPaths}`,
  );
  console.log(`  partition digest ${value.partitionDigest}`);
  console.log(`  excluded for an empty matn key: ${reused ? 'see clusters.review.json' : emptyMatn.length}`);
  console.log(`  llmCalls ${manifest.llmCalls}`);
}

await main();
