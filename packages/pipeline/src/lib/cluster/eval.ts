import { createHash } from 'node:crypto';

import type { Book, ClusterFile, MatnCluster } from '@isnad/shared';
import { normalizeMatnKey } from '@isnad/shared';

import type { MatnInput } from './assemble';
import { clusterDigest } from './assemble';

/**
 * The M4 checks that run without a human reviewer.
 *
 * `docs/test-plan-m3-m4.md` §3 asks for an exact partition match against a
 * hand-built 100-hadith gold set (G-CLUST). That audit is owner-blocked (Q3 names
 * no reviewer), so this module measures what is *mechanical* and still catches
 * the failures that matter:
 *
 * 1. **Identical matns never split.** Every group of records whose
 *    `normalizeMatnKey` is equal must land in one cluster. DEF-04 defines that
 *    class without a threshold, so the gate is 100% — and it is checked over the
 *    whole corpus, with the seeded 100-record sample reported next to it because
 *    that is the sample the owner named.
 * 2. **The published counts are true.** `memberCount`, `numberCount`,
 *    `bookCount`, `books` and `pathCount` are recomputed from `members` and
 *    `paths`, the reference label is cross-checked against `hadithId`, and the
 *    partition digest is recomputed from the file itself.
 *
 * No grading vocabulary is inspected here (D7): this module is about structure.
 * The static scan for grading words lives in `eval-clusters.ts`, and it skips the
 * printed matn — «حكم» is an ordinary Arabic word that occurs in the source text.
 */

export interface SampleOptions {
  /** Fixed seed: the sample must be reproducible, not merely «random». */
  seed: number;
  /** Records taken from each book. */
  perBook: number;
}

export type ClusterViolationKind =
  | 'split-identical-group'
  | 'count-mismatch'
  | 'label-mismatch'
  | 'duplicate-member'
  | 'missing-member'
  | 'digest-mismatch';

export interface ClusterViolation {
  kind: ClusterViolationKind;
  detail: string;
}

export interface ClusterEvalReport {
  identical: {
    groups: number;
    records: number;
    groupsInOneCluster: number;
    accuracy: number;
  };
  sample: {
    seed: number;
    perBook: number;
    size: number;
    bukhari: number;
    muslim: number;
    hadithIds: string[];
    identicalGroups: number;
    identicalRecords: number;
    groupsInOneCluster: number;
  };
  counts: {
    clusters: number;
    members: number;
    numberCountOk: number;
    bookCountOk: number;
    pathCountOk: number;
    labelOk: number;
    digestOk: boolean;
  };
  violations: ClusterViolation[];
  passed: boolean;
}

/** sha256(`${seed}:${hadithId}`) — a stable, seed-dependent sort key. */
function sampleRank(seed: number, hadithId: string): string {
  return createHash('sha256').update(`${seed}:${hadithId}`).digest('hex');
}

/**
 * Takes `perBook` records from each book, chosen by hashing the id with the seed
 * and keeping the smallest hashes. Rerunning with the same seed and the same
 * record set selects the identical sample — the plan's reproducibility rule
 * (§0.4) applied to the sample itself, not only to the partition.
 */
export function selectSample(records: readonly MatnInput[], options: SampleOptions): MatnInput[] {
  const byBook = new Map<Book, MatnInput[]>([
    ['bukhari', []],
    ['muslim', []],
  ]);
  for (const record of records) byBook.get(record.book)?.push(record);
  const chosen: MatnInput[] = [];
  for (const book of ['bukhari', 'muslim'] as const) {
    const bucket = byBook.get(book) ?? [];
    bucket.sort((left, right) => {
      const a = sampleRank(options.seed, left.hadithId);
      const b = sampleRank(options.seed, right.hadithId);
      return a < b ? -1 : a > b ? 1 : 0;
    });
    chosen.push(...bucket.slice(0, options.perBook));
  }
  return chosen;
}

function labelOf(record: { book: Book; hadithId: string }): string {
  const prefix = `${record.book}:`;
  return record.hadithId.startsWith(prefix) ? record.hadithId.slice(prefix.length) : record.hadithId;
}

export function evaluateClusters(
  file: ClusterFile,
  records: readonly MatnInput[],
  options: SampleOptions,
): ClusterEvalReport {
  const violations: ClusterViolation[] = [];
  const clusterOf = new Map<string, number>();

  let members = 0;
  let numberCountOk = 0;
  let bookCountOk = 0;
  let pathCountOk = 0;
  let labelOk = 0;

  for (const cluster of file.clusters) {
    members += cluster.members.length;
    for (const member of cluster.members) {
      if (clusterOf.has(member.hadithId)) {
        violations.push({
          kind: 'duplicate-member',
          detail: `${member.hadithId} is in clusters ${clusterOf.get(member.hadithId)} and ${cluster.clusterId}`,
        });
      } else {
        clusterOf.set(member.hadithId, cluster.clusterId);
      }
    }
    const checks = new ClusterChecks(cluster, violations);
    checks.run();
    const ok = checks.result();
    if (ok.number) numberCountOk += 1;
    if (ok.books) bookCountOk += 1;
    if (ok.paths) pathCountOk += 1;
    if (ok.label) labelOk += 1;
  }

  for (const record of records) {
    if (!clusterOf.has(record.hadithId)) {
      violations.push({ kind: 'missing-member', detail: `${record.hadithId} is in no cluster` });
    }
  }

  const digest = clusterDigest(file.clusters);
  if (digest !== file.partitionDigest) {
    violations.push({
      kind: 'digest-mismatch',
      detail: `file says ${file.partitionDigest}, recomputed ${digest}`,
    });
  }

  const identical = checkIdenticalGroups(records, clusterOf, violations);
  const sample = checkSample(records, clusterOf, options, violations);

  const passed =
    violations.length === 0 &&
    identical.groups > 0 &&
    identical.groupsInOneCluster === identical.groups &&
    numberCountOk === file.clusters.length &&
    bookCountOk === file.clusters.length &&
    pathCountOk === file.clusters.length &&
    labelOk === file.clusters.length &&
    digest === file.partitionDigest;

  return {
    identical,
    sample,
    counts: {
      clusters: file.clusters.length,
      members,
      numberCountOk,
      bookCountOk,
      pathCountOk,
      labelOk,
      digestOk: digest === file.partitionDigest,
    },
    violations,
    passed,
  };
}

function checkIdenticalGroups(
  records: readonly MatnInput[],
  clusterOf: ReadonlyMap<string, number>,
  violations: ClusterViolation[],
): ClusterEvalReport['identical'] {
  const groups = new Map<string, MatnInput[]>();
  for (const record of records) {
    const key = normalizeMatnKey(record.matnText);
    const bucket = groups.get(key);
    if (bucket) bucket.push(record);
    else groups.set(key, [record]);
  }

  let groupCount = 0;
  let recordCount = 0;
  let oneCluster = 0;
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    groupCount += 1;
    recordCount += group.length;
    const clusterIds = new Set<number | undefined>();
    for (const record of group) clusterIds.add(clusterOf.get(record.hadithId));
    if (clusterIds.size === 1 && !clusterIds.has(undefined)) oneCluster += 1;
    else {
      violations.push({
        kind: 'split-identical-group',
        detail: `identical matns split across ${[...clusterIds].join(', ')}: ${group
          .map((record) => record.hadithId)
          .join(', ')}`,
      });
    }
  }
  return {
    groups: groupCount,
    records: recordCount,
    groupsInOneCluster: oneCluster,
    accuracy: groupCount === 0 ? 1 : oneCluster / groupCount,
  };
}

function checkSample(
  records: readonly MatnInput[],
  clusterOf: ReadonlyMap<string, number>,
  options: SampleOptions,
  violations: ClusterViolation[],
): ClusterEvalReport['sample'] {
  const sample = selectSample(records, options);
  const groups = new Map<string, MatnInput[]>();
  for (const record of sample) {
    const key = normalizeMatnKey(record.matnText);
    const bucket = groups.get(key);
    if (bucket) bucket.push(record);
    else groups.set(key, [record]);
  }

  let identicalGroups = 0;
  let identicalRecords = 0;
  let groupsInOneCluster = 0;
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    identicalGroups += 1;
    identicalRecords += group.length;
    const clusterIds = new Set<number | undefined>();
    for (const record of group) clusterIds.add(clusterOf.get(record.hadithId));
    if (clusterIds.size === 1 && !clusterIds.has(undefined)) groupsInOneCluster += 1;
    else {
      violations.push({
        kind: 'split-identical-group',
        detail: `sample: identical matns split across ${[...clusterIds].join(', ')}: ${group
          .map((record) => record.hadithId)
          .join(', ')}`,
      });
    }
  }

  const perBook = new Map<Book, number>([
    ['bukhari', 0],
    ['muslim', 0],
  ]);
  for (const record of sample) perBook.set(record.book, (perBook.get(record.book) ?? 0) + 1);

  return {
    seed: options.seed,
    perBook: options.perBook,
    size: sample.length,
    bukhari: perBook.get('bukhari') ?? 0,
    muslim: perBook.get('muslim') ?? 0,
    hadithIds: sample.map((record) => record.hadithId),
    identicalGroups,
    identicalRecords,
    groupsInOneCluster,
  };
}

/** Recomputes every count a cluster publishes from its own member ids. */
class ClusterChecks {
  private readonly ok = { number: true, books: true, paths: true, label: true };

  constructor(
    private readonly cluster: MatnCluster,
    private readonly violations: ClusterViolation[],
  ) {}

  result(): typeof this.ok {
    return this.ok;
  }

  run(): void {
    const { cluster, violations } = this;
    const labels = new Set(cluster.members.map((member) => `${member.book}:${member.refLabel}`));
    const books = new Set(cluster.members.map((member) => member.book));
    const paths = new Set(cluster.paths);

    this.ok.number =
      cluster.memberCount === cluster.members.length &&
      cluster.numberCount === labels.size &&
      cluster.numberCount === cluster.members.length;
    if (!this.ok.number) {
      violations.push({
        kind: 'count-mismatch',
        detail: `cluster ${cluster.clusterId}: memberCount ${cluster.memberCount}, members ${cluster.members.length}, numberCount ${cluster.numberCount}, distinct labels ${labels.size}`,
      });
    }

    this.ok.books =
      cluster.bookCount === books.size &&
      cluster.books.length === books.size &&
      cluster.bookCount >= 1 &&
      cluster.bookCount <= 2 &&
      cluster.books.every((book) => books.has(book));
    if (!this.ok.books) {
      violations.push({
        kind: 'count-mismatch',
        detail: `cluster ${cluster.clusterId}: bookCount ${cluster.bookCount}, books ${cluster.books.join(',')}, distinct ${books.size}`,
      });
    }

    this.ok.paths = cluster.pathCount === paths.size && cluster.pathCount === cluster.paths.length;
    if (!this.ok.paths) {
      violations.push({
        kind: 'count-mismatch',
        detail: `cluster ${cluster.clusterId}: pathCount ${cluster.pathCount}, paths ${cluster.paths.length}, distinct ${paths.size}`,
      });
    }

    // The label must be the printed reference and its integer part must be the
    // stored `refNumber`; a mismatch means a number was taken from the dataset's
    // own sequence instead of the reference (D2, DEF-07).
    for (const member of cluster.members) {
      const expected = labelOf(member);
      const integer = Number.parseInt(expected, 10);
      if (member.refLabel !== expected || member.refNumber !== integer) {
        this.ok.label = false;
        violations.push({
          kind: 'label-mismatch',
          detail: `cluster ${cluster.clusterId}: ${member.hadithId} has label ${member.refLabel} / number ${member.refNumber}`,
        });
      }
    }
  }
}
