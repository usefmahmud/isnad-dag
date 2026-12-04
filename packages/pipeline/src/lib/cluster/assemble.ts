import { createHash } from 'node:crypto';

import type { Book, ClusterLevel, MatnCluster } from '@isnad/shared';
import { normalizeMatnKey } from '@isnad/shared';

import {
  bottomHashes,
  charEditRatio,
  jaccard,
  keyTokens,
  shingleHashes,
  tokenJaccard,
} from './similarity';

/**
 * The M4 partition: identical matns first, then a greedy, representative-based
 * agglomeration of the rest.
 *
 * Why this shape:
 *
 * 1. **Exact keys are grouped first and never split.** DEF-04 says two records
 *    with the same `normalizeMatnKey` are *identical*; if clustering could break
 *    that group the level label would be a lie. Seeding those groups also makes
 *    the 100-hadith audit («identical matns cluster 100%») a structural property
 *    rather than a tuned outcome.
 * 2. **Every record is compared against a cluster's representative, not against
 *    every member.** Single-linkage would chain A~B~C into one cluster whose
 *    ends are not similar; representative linkage keeps `minJaccard` (which the
 *    schema publishes) true by construction.
 * 3. **Order is fixed.** Seeds sort by size, then first index; singletons sort by
 *    token count, then index. No `Map` iteration order, no randomness, so a rerun
 *    yields the same partition digest (`clusterDigest`).
 *
 * No authenticity judgement is made anywhere (D7): the only labels are textual.
 */

export interface MatnInput {
  hadithId: string;
  book: Book;
  refNumber: number;
  /** The printed matn, verbatim. Never normalised in place. */
  matnText: string;
}

/** One chain of one record; `sequenceKey` is the ordered narrator key sequence. */
export interface ChainPath {
  hadithId: string;
  branchIndex: number;
  sequenceKey: string;
}

export interface ClusterParams {
  /** Word n-gram size for the fingerprint. */
  shingleSize: number;
  /** Candidate floor: shingle Jaccard at or above this joins a cluster. */
  minJaccard: number;
  /** `near` floor on the same statistic (DEF-04). */
  nearJaccard: number;
  /** `near` ceiling on normalised character edit distance (DEF-04). */
  nearEditRatio: number;
  /** Matns with fewer tokens get no fuzzy join; they are too short to fingerprint. */
  minTokensForFuzzy: number;
  /** Smallest-hash sketch length used as the candidate index. */
  sketchSize: number;
  /** Minimum token-set Jaccard for a candidate to be confirmed (shared-token check). */
  minTokenJaccard: number;
}

export const DEFAULT_CLUSTER_PARAMS: ClusterParams = {
  shingleSize: 3,
  minJaccard: 0.75,
  nearJaccard: 0.9,
  nearEditRatio: 0.15,
  minTokensForFuzzy: 4,
  sketchSize: 24,
  minTokenJaccard: 0.5,
};

export interface ClusterStats {
  records: number;
  clusters: number;
  identical: number;
  near: number;
  variant: number;
  shortSingleton: number;
  singletons: number;
  largestCluster: number;
  meanMembers: number;
  meanPaths: number;
}

export interface AssembleResult {
  clusters: MatnCluster[];
  stats: ClusterStats;
  /** Records that have no chain row at all (the six `no_isnad` records). */
  recordsWithoutChain: number;
}

const BOOK_ORDER: Record<Book, number> = { bukhari: 0, muslim: 1 };

interface RecordView {
  index: number;
  hadithId: string;
  book: Book;
  refNumber: number;
  matnText: string;
  key: string;
  tokens: string[];
  shingles: Uint32Array;
  tokenSet: ReadonlySet<string>;
}

interface WorkingCluster {
  /** First member added (a record index); the tie-break for ordering. */
  repIndex: number;
  /** The representative's key at creation time. */
  repKey: string;
  shingles: Uint32Array;
  tokenSet: ReadonlySet<string>;
  members: number[];
  /** Shingle Jaccard of every member against the representative (rep = 1). */
  jaccards: number[];
  /** Distinct exact keys in the cluster. */
  keys: Set<string>;
  short: boolean;
}

/**
 * The printed reference label of a record: `hadithId` is `book:label`, and the
 * label is the only unique reference key (D2 — Bukhari repeats share an integer
 * part, Muslim repeats share an integer part too).
 */
function refLabel(record: { book: Book; hadithId: string }): string {
  const prefix = `${record.book}:`;
  return record.hadithId.startsWith(prefix) ? record.hadithId.slice(prefix.length) : record.hadithId;
}

function recordOrderKey(record: RecordView): [number, number, string] {
  return [BOOK_ORDER[record.book], record.refNumber, record.hadithId];
}

function compareRecords(left: RecordView, right: RecordView): number {
  const a = recordOrderKey(left);
  const b = recordOrderKey(right);
  if (a[0] !== b[0]) return a[0] - b[0];
  if (a[1] !== b[1]) return a[1] - b[1];
  return a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0;
}

/**
 * Runs the partition. Deterministic: same inputs and params → same clusters,
 * same ids, same digest.
 */
export function assembleClusters(
  records: readonly MatnInput[],
  chainsByHadith: ReadonlyMap<string, readonly ChainPath[]>,
  params: ClusterParams = DEFAULT_CLUSTER_PARAMS,
): AssembleResult {
  const views: RecordView[] = records.map((record, index) => {
    const key = normalizeMatnKey(record.matnText);
    const tokens = keyTokens(key);
    return {
      index,
      hadithId: record.hadithId,
      book: record.book,
      refNumber: record.refNumber,
      matnText: record.matnText,
      key,
      tokens,
      shingles: shingleHashes(tokens, params.shingleSize),
      tokenSet: new Set(tokens),
    };
  });

  // — 1. exact groups ————————————————————————————————————————————————
  const exactGroups = new Map<string, number[]>();
  for (const view of views) {
    const bucket = exactGroups.get(view.key);
    if (bucket) bucket.push(view.index);
    else exactGroups.set(view.key, [view.index]);
  }

  const working: WorkingCluster[] = [];
  const created = new Set<number>();

  const seeds = [...exactGroups.values()]
    .filter((group) => group.length > 1)
    .sort((left, right) => right.length - left.length || (left[0] as number) - (right[0] as number));

  for (const group of seeds) {
    const first = views[group[0] as number] as RecordView;
    const cluster: WorkingCluster = {
      repIndex: first.index,
      repKey: first.key,
      shingles: first.shingles,
      tokenSet: first.tokenSet,
      members: [],
      jaccards: [],
      keys: new Set([first.key]),
      short: false,
    };
    for (const member of group) {
      cluster.members.push(member);
      cluster.jaccards.push(1);
      created.add(member);
    }
    working.push(cluster);
  }

  // — 2. candidate index over the seeds ——————————————————————————————
  const index = new Map<number, number[]>();
  const indexCluster = (clusterIndex: number): void => {
    const cluster = working[clusterIndex] as WorkingCluster;
    for (const hash of bottomHashes(cluster.shingles, params.sketchSize)) {
      const bucket = index.get(hash);
      if (bucket) bucket.push(clusterIndex);
      else index.set(hash, [clusterIndex]);
    }
  };
  for (let clusterIndex = 0; clusterIndex < working.length; clusterIndex += 1) {
    indexCluster(clusterIndex);
  }

  // — 3. the remaining records, longest first ————————————————————————
  const leftovers = views
    .filter((view) => !created.has(view.index))
    .sort((left, right) => right.tokens.length - left.tokens.length || left.index - right.index);

  for (const view of leftovers) {
    if (view.tokens.length < params.minTokensForFuzzy || view.shingles.length === 0) {
      working.push({
        repIndex: view.index,
        repKey: view.key,
        shingles: view.shingles,
        tokenSet: view.tokenSet,
        members: [view.index],
        jaccards: [1],
        keys: new Set([view.key]),
        short: true,
      });
      continue;
    }

    const votes = new Map<number, number>();
    for (const hash of bottomHashes(view.shingles, params.sketchSize)) {
      for (const clusterIndex of index.get(hash) ?? []) {
        votes.set(clusterIndex, (votes.get(clusterIndex) ?? 0) + 1);
      }
    }

    let best = -1;
    let bestScore = 0;
    for (const [clusterIndex, count] of votes) {
      if (count < 2) continue;
      const cluster = working[clusterIndex] as WorkingCluster;
      const score = jaccard(view.shingles, cluster.shingles);
      if (score < params.minJaccard) continue;
      if (tokenJaccard(view.tokenSet, cluster.tokenSet) < params.minTokenJaccard) continue;
      if (score > bestScore || (score === bestScore && best >= 0 && clusterIndex < best)) {
        best = clusterIndex;
        bestScore = score;
      }
    }

    if (best < 0) {
      const clusterIndex = working.length;
      working.push({
        repIndex: view.index,
        repKey: view.key,
        shingles: view.shingles,
        tokenSet: view.tokenSet,
        members: [view.index],
        jaccards: [1],
        keys: new Set([view.key]),
        short: false,
      });
      indexCluster(clusterIndex);
      continue;
    }

    const target = working[best] as WorkingCluster;
    target.members.push(view.index);
    target.jaccards.push(bestScore);
    target.keys.add(view.key);
  }

  // — 4. levels, representatives and ids ——————————————————————————————
  const built = working.map((cluster) => buildCluster(cluster, views, chainsByHadith, params));
  // Ids follow the representative member's reference order (bukhari first, then
  // refNumber), which is a property of the text, not of the run.
  built.sort((left, right) => {
    if (left.order[0] !== right.order[0]) return left.order[0] - right.order[0];
    if (left.order[1] !== right.order[1]) return left.order[1] - right.order[1];
    return left.order[2] < right.order[2] ? -1 : left.order[2] > right.order[2] ? 1 : 0;
  });
  const clusters: MatnCluster[] = built.map((entry, index) => ({
    ...entry.cluster,
    clusterId: index + 1,
  }));
  const stats = summarize(clusters, views.length);
  const recordsWithoutChain = clusters
    .flatMap((cluster) => cluster.members)
    .filter((member) => !chainsByHadith.has(member.hadithId)).length;

  return { clusters, stats, recordsWithoutChain };
}

function buildCluster(
  cluster: WorkingCluster,
  views: readonly RecordView[],
  chainsByHadith: ReadonlyMap<string, readonly ChainPath[]>,
  params: ClusterParams,
): { cluster: MatnCluster; order: [number, number, string] } {
  const members = cluster.members
    .map((index) => views[index] as RecordView)
    .sort((left, right) => compareRecords(left, right));

  // Representative: the most frequent exact form, then the longest, then the
  // earliest member. Its printed text comes from the earliest record printing it.
  const byKey = new Map<string, RecordView[]>();
  for (const member of members) {
    const bucket = byKey.get(member.key);
    if (bucket) bucket.push(member);
    else byKey.set(member.key, [member]);
  }
  let repKey = cluster.repKey;
  let repGroup = byKey.get(repKey) ?? [members[0] as RecordView];
  for (const [key, group] of byKey) {
    if (group.length > repGroup.length) {
      repKey = key;
      repGroup = group;
    } else if (group.length === repGroup.length && key.length > repKey.length) {
      repKey = key;
      repGroup = group;
    }
  }
  const representative = repGroup[0] as RecordView;

  const minJaccard = cluster.jaccards.reduce((min, value) => Math.min(min, value), 1);
  const level = classify(cluster, members, minJaccard, params);

  const books = [...new Set(members.map((member) => member.book))].sort(
    (left, right) => BOOK_ORDER[left] - BOOK_ORDER[right],
  );
  const numbers = new Set(members.map((member) => `${member.book}:${refLabel(member)}`));

  const paths: string[] = [];
  const seenPaths = new Set<string>();
  for (const member of members) {
    for (const chain of chainsByHadith.get(member.hadithId) ?? []) {
      if (seenPaths.has(chain.sequenceKey)) continue;
      seenPaths.add(chain.sequenceKey);
      paths.push(`${chain.hadithId}#${chain.branchIndex}`);
    }
  }

  return {
    cluster: {
      // Ids are assigned by `assembleClusters` from the representative order.
      clusterId: 1,
      matn: representative.matnText,
      matnKey: repKey,
      level,
      pathCount: paths.length,
      bookCount: books.length,
      numberCount: numbers.size,
      memberCount: members.length,
      books,
      minJaccard: Number(minJaccard.toFixed(4)),
      paths,
      members: members.map((member) => ({
        hadithId: member.hadithId,
        book: member.book,
        refLabel: refLabel(member),
        refNumber: member.refNumber,
      })),
    },
    order: recordOrderKey(representative),
  };
}

function classify(
  cluster: WorkingCluster,
  members: readonly RecordView[],
  minJaccard: number,
  params: ClusterParams,
): ClusterLevel {
  if (cluster.keys.size === 1) return 'identical';
  if (minJaccard < params.nearJaccard) return 'variant';
  for (const member of members) {
    if (member.key === cluster.repKey) continue;
    if (charEditRatio(member.key, cluster.repKey, params.nearEditRatio) > params.nearEditRatio) {
      return 'variant';
    }
  }
  return 'near';
}

function summarize(clusters: readonly MatnCluster[], records: number): ClusterStats {
  const stats: ClusterStats = {
    records,
    clusters: clusters.length,
    identical: 0,
    near: 0,
    variant: 0,
    shortSingleton: 0,
    singletons: 0,
    largestCluster: 0,
    meanMembers: 0,
    meanPaths: 0,
  };
  let members = 0;
  let paths = 0;
  for (const cluster of clusters) {
    stats[cluster.level] += 1;
    if (cluster.memberCount === 1) {
      stats.singletons += 1;
      // A one-member cluster that is short is the `shortSingleton` bucket.
      if (cluster.matnKey.split(' ').length < 4) stats.shortSingleton += 1;
    }
    stats.largestCluster = Math.max(stats.largestCluster, cluster.memberCount);
    members += cluster.memberCount;
    paths += cluster.pathCount;
  }
  stats.meanMembers = clusters.length === 0 ? 0 : Number((members / clusters.length).toFixed(3));
  stats.meanPaths = clusters.length === 0 ? 0 : Number((paths / clusters.length).toFixed(3));
  return stats;
}

/**
 * SHA-256 over the partition only — cluster id plus the sorted member ids of
 * every cluster. `generatedAt` and the statistics are deliberately excluded so a
 * rerun diff answers «did the partition change?», which is the question the test
 * plan (§0.4) asks.
 */
export function clusterDigest(clusters: readonly MatnCluster[]): string {
  const lines = [...clusters]
    .sort((left, right) => left.clusterId - right.clusterId)
    .map((cluster) => {
      const ids = cluster.members.map((member) => member.hadithId).sort();
      return `${cluster.clusterId}\t${ids.join(',')}`;
    });
  return createHash('sha256').update(lines.join('\n')).digest('hex');
}
