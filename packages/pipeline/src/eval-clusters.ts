import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import {
  type ClusterFile,
  ClusterFileSchema,
  type SplitResult,
  SplitResultSchema,
  normalizeMatnKey,
} from '@isnad/shared';

import { type MatnInput } from './lib/cluster/assemble';
import { evaluateClusters } from './lib/cluster/eval';
import { readJson, writeJson } from './lib/io';
import { outDir, paths } from './lib/paths';
import { readJsonlValidated } from './lib/stage';

/**
 * `eval:clusters` — the M4 gate, mechanical half.
 *
 * Reads the shipped `data/out/clusters.json`, recounts every cluster from its own
 * member ids, recomputes the partition digest, and runs the identical-matn gate
 * over the whole corpus (with the seeded 100-record sample reported beside it).
 * Exit code 1 on any failure, so CI can gate on it.
 *
 * The hand-built G-CLUST audit from the test plan is **not** performed here: no
 * reviewer is named yet (Q3), and a partition compared against itself is not a
 * measurement. The report says `goldPartition: unverified` for that reason.
 */

const SAMPLE_SEED = 20261204;
const SAMPLE_PER_BOOK = 50;

/**
 * Grading vocabulary that must not appear in any M4 module, schema or cluster
 * metadata (D7, test plan §4).
 *
 * The printed matn is deliberately excluded from the scan: «حكم» is an ordinary
 * Arabic word that occurs 193 times in the source text, so scanning verbatim text
 * would fail every run for a reason that has nothing to do with this project.
 * What is scanned is everything the pipeline *authored* — the schema, the M4
 * modules, and the cluster metadata — where a grading word would be a real leak.
 */
const GRADING_PATTERN = /\b(sahih|da'if|daif|hasan|grade|graded|hukm)\b|صحيح|ضعيف|حكم/iu;

const M4_SOURCES = [
  'packages/shared/src/schemas/cluster.ts',
  'packages/pipeline/src/lib/cluster/assemble.ts',
  'packages/pipeline/src/lib/cluster/similarity.ts',
  'packages/pipeline/src/lib/cluster/json-stage.ts',
  'packages/pipeline/src/cluster-matns.ts',
];

function metadataOf(file: ClusterFile): string {
  return JSON.stringify({
    params: file.params,
    stats: file.stats,
    clusters: file.clusters.map((cluster) => ({
      clusterId: cluster.clusterId,
      level: cluster.level,
      pathCount: cluster.pathCount,
      bookCount: cluster.bookCount,
      numberCount: cluster.numberCount,
      memberCount: cluster.memberCount,
      books: cluster.books,
      minJaccard: cluster.minJaccard,
      members: cluster.members,
      paths: cluster.paths,
    })),
  });
}

async function scanForGrading(root: string, file: ClusterFile): Promise<string[]> {
  const hits: string[] = [];
  if (GRADING_PATTERN.test(metadataOf(file))) hits.push('clusters.json (metadata)');
  for (const relative of M4_SOURCES) {
    const text = await readFile(resolve(root, relative), 'utf8');
    if (GRADING_PATTERN.test(text)) hits.push(relative);
  }
  return hits;
}

async function main(): Promise<void> {
  const root = resolve(import.meta.dirname, '../../..');
  const clustersPath = resolve(outDir, 'clusters.json');
  const manifest = await readJson<{ llmCalls?: number; status?: string }>(
    resolve(paths.manifests, 'matn-clusters.json'),
  );

  const file = ClusterFileSchema.parse(JSON.parse(await readFile(clustersPath, 'utf8')));
  const splitRows = await readJsonlValidated<SplitResult>(paths.splitCorpus, SplitResultSchema);
  const records: MatnInput[] = splitRows
    .map((row) => ({
      hadithId: row.hadithId,
      book: row.book,
      refNumber: row.refNumber,
      matnText: row.matnText,
    }))
    // The stage excludes matns that normalise to nothing; the eval must use the
    // same population or every excluded record would look «missing».
    .filter((record) => normalizeMatnKey(record.matnText).length > 0);

  const report = evaluateClusters(file, records, { seed: SAMPLE_SEED, perBook: SAMPLE_PER_BOOK });
  const gradingHits = await scanForGrading(root, file);
  const llmCalls = manifest.llmCalls ?? -1;

  const failures: string[] = [];
  if (!report.passed) failures.push(`mechanical checks failed: ${report.violations.length} violation(s)`);
  if (gradingHits.length > 0) failures.push(`grading vocabulary in: ${gradingHits.join(', ')}`);
  if (llmCalls !== 0) failures.push(`llmCalls = ${llmCalls}, expected 0`);

  const artifact = {
    generatedAt: new Date().toISOString(),
    stage: 'eval:clusters',
    clusters: clustersPath,
    partitionDigest: file.partitionDigest,
    identical: report.identical,
    sample: report.sample,
    counts: report.counts,
    violations: report.violations,
    gradingHits,
    llmCalls,
    goldPartition: 'unverified — no reviewer named (Q3); G-CLUST not compared',
    passed: failures.length === 0,
    failures,
  };
  await writeJson(resolve(outDir, 'eval-clusters.json'), artifact);

  const { counts, identical, sample } = report;
  console.log('eval:clusters — M4 gate');
  console.log(`  clusters ${counts.clusters}, members ${counts.members}`);
  console.log(
    `  counts ok: number ${counts.numberCountOk}/${counts.clusters}, ` +
      `books ${counts.bookCountOk}/${counts.clusters}, ` +
      `paths ${counts.pathCountOk}/${counts.clusters}, ` +
      `labels ${counts.labelOk}/${counts.clusters}, ` +
      `digest ${counts.digestOk ? 'ok' : 'MISMATCH'}`,
  );
  console.log(
    `  identical gate (whole corpus): ${identical.groupsInOneCluster}/${identical.groups} groups ` +
      `(${identical.records} records) in one cluster = ${(identical.accuracy * 100).toFixed(1)}%`,
  );
  console.log(
    `  seeded sample: ${sample.size} records (${sample.bukhari} bukhari, ${sample.muslim} muslim, seed ${sample.seed}), ` +
      `${sample.identicalGroups} identical groups, ${sample.groupsInOneCluster} intact`,
  );
  console.log(`  grading vocabulary hits: ${gradingHits.length === 0 ? 'none' : gradingHits.join(', ')}`);
  console.log(`  llmCalls ${llmCalls}`);
  if (failures.length > 0) {
    console.error(`  FAIL — ${failures.join('; ')}`);
    for (const violation of report.violations.slice(0, 10)) {
      console.error(`    ${violation.kind}: ${violation.detail}`);
    }
    process.exitCode = 1;
    return;
  }
  console.log('  PASS');
}

await main();
