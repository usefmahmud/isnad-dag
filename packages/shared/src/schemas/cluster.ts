import { z } from 'zod';

import { BookSchema } from './book';

/**
 * M4 — matn clusters (`data/out/clusters.json`).
 *
 * The clustering is **textual only**. A cluster says «these printed matns are
 * the same wording (or close to it)» and nothing else: it is not a judgement
 * that the reports agree, that one is a witness of another, or that any of them
 * is sound. That is why the only labels here are `identical` / `near` /
 * `variant` and why every number in the row is a text statistic (Jaccard over
 * shingle sets, number of paths, the books the paths come from).
 *
 * Counts follow `docs/definitions.md` DEF-06/DEF-07: `pathCount` counts distinct
 * ordered narrator sequences, `numberCount` counts distinct `(book, refNumber)`
 * pairs and must equal `memberCount`, `bookCount` is 1..2. Every count ships with
 * the ids it was computed from, so a reviewer can recount by hand.
 */

export const ClusterLevelSchema = z.enum([
  /** Every member's normalised token sequence is character-identical (DEF-04). */
  'identical',
  /** Not identical; min pairwise Jaccard ≥ 0.90 and char edit ratio ≤ 0.15. */
  'near',
  /** Same matn, materially different wording: min pairwise Jaccard in [0.75, 0.90). */
  'variant',
]);

export type ClusterLevel = z.infer<typeof ClusterLevelSchema>;

export const ClusterMemberSchema = z.object({
  hadithId: z.string().min(1),
  book: BookSchema,
  /**
   * The reference number is *not* a unique key: D2 keeps repeat reports under
   * `402` and `402.2` with the same integer part. The printed label (the part of
   * `hadithId` after `book:`) is what identifies a member, and `numberCount`
   * counts distinct labels, never `sourceNumber` (DEF-07).
   */
  refLabel: z.string().min(1),
  refNumber: z.number().int().positive(),
});

export type ClusterMember = z.infer<typeof ClusterMemberSchema>;

/**
 * One distinct path (DEF-06), named by the first chain that prints it:
 * `${hadithId}#${branchIndex}`. Several members may print the same path and it
 * is counted once.
 */
export const ClusterPathRefSchema = z.string().regex(/^.+#\d+$/);

export const MatnClusterSchema = z.object({
  clusterId: z.number().int().positive(),
  /** The representative matn: a printed slice, never a normalised key. */
  matn: z.string().min(1),
  /** Lossy key of the representative (`normalizeMatnKey`). Never displayed. */
  matnKey: z.string().min(1),
  level: ClusterLevelSchema,
  /** DEF-06: distinct ordered narrator sequences among the members' chains. */
  pathCount: z.number().int().nonnegative(),
  /** DEF-07: distinct books (`bukhari`, `muslim`) among the members. */
  bookCount: z.number().int().min(1).max(2),
  /** DEF-07: distinct `(book, refNumber)` pairs; equals `memberCount`. */
  numberCount: z.number().int().positive(),
  /** Number of hadith records in the cluster (`members.length`). */
  memberCount: z.number().int().positive(),
  /** Distinct books, in the fixed order bukhari, muslim. */
  books: z.array(BookSchema).min(1).max(2),
  /** Smallest shingle Jaccard between any member and the representative. */
  minJaccard: z.number().min(0).max(1),
  /** The chain ids the `pathCount` was computed from, one per distinct path. */
  paths: z.array(ClusterPathRefSchema),
  members: z.array(ClusterMemberSchema).min(1),
});

export type MatnCluster = z.infer<typeof MatnClusterSchema>;

export const ClusterFileSchema = z.object({
  schemaVersion: z.literal(1),
  generatedAt: z.string(),
  /** Stage params, so a partition can be reproduced from the file alone. */
  params: z.record(z.string(), z.unknown()),
  /** Stable digest of the partition (`clusterDigest`), for rerun diffs. */
  partitionDigest: z.string().regex(/^[0-9a-f]{64}$/),
  stats: z.object({
    records: z.number().int().nonnegative(),
    clusters: z.number().int().nonnegative(),
    identical: z.number().int().nonnegative(),
    near: z.number().int().nonnegative(),
    variant: z.number().int().nonnegative(),
    /** Clusters left as singletons because the matn was too short to fingerprint. */
    shortSingleton: z.number().int().nonnegative(),
    /** Clusters with exactly one member (any length). */
    singletons: z.number().int().nonnegative(),
    largestCluster: z.number().int().nonnegative(),
    meanMembers: z.number().nonnegative(),
    meanPaths: z.number().nonnegative(),
  }),
  clusters: z.array(MatnClusterSchema),
});

export type ClusterFile = z.infer<typeof ClusterFileSchema>;
