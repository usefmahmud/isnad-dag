import { z } from 'zod';

import { BookSchema } from './book';
import { ChainKindSchema } from './chain';

/**
 * The hand-built gold set (PLAN §7, issue M2-06).
 *
 * One line per record under `data/gold/gold-50.jsonl`, validated here so an
 * edited file cannot silently drift. Everything is camelCase like the other
 * internal contracts; `ChainExtraction` is the only snake_case exception and
 * that is the LLM's schema, not this one.
 *
 * The record stores the **whole** source text as well as both halves, so a
 * validator can assert `isnadText + matnText` reconstructs `arabicText` and
 * every `rawName` is a substring of the isnad. That invariant is what makes
 * "verbatim" checkable instead of a promise.
 */

export const GoldStratumSchema = z.enum([
  /** plain connected chain */
  'simple',
  /** branches split by the tahwil marker */
  'tahwil',
  /** the compiler's shaykh is missing */
  'muallaq',
  /** a Successor reports directly from the Prophet */
  'mursal',
  /** names that genuinely collide on the page (ابن شهاب, أبيه, الحسن …) */
  'similar-names',
  /** one term governs two or more narrators at the same level */
  'collective',
]);

export type GoldStratum = z.infer<typeof GoldStratumSchema>;

export const GoldLinkSchema = z.object({
  position: z.number().int().nonnegative(),
  /** Verbatim slice of `isnadText`, tashkeel included. */
  rawName: z.string().min(1),
  /** The term that introduced him, or null when the chain simply starts. */
  transmissionTerm: z.string().min(1).nullable(),
});

export type GoldLink = z.infer<typeof GoldLinkSchema>;

export const GoldChainSchema = z.object({
  kind: ChainKindSchema,
  /** Ordered from the compiler's shaykh (0) towards the Prophet ﷺ. */
  links: z.array(GoldLinkSchema).min(1),
});

export type GoldChain = z.infer<typeof GoldChainSchema>;

export const GoldRecordSchema = z.object({
  schemaVersion: z.literal(1),
  hadithId: z.string().min(1),
  book: BookSchema,
  /** Reference sequence; null for a record the source left unnumbered. */
  refNumber: z.number().int().positive().nullable(),
  refLabel: z.string().min(1),
  sourceNumber: z.number().positive(),
  arabicText: z.string().min(1),
  isnadText: z.string().min(1),
  matnText: z.string().min(1),
  chains: z.array(GoldChainSchema).min(1),
  strata: z.array(GoldStratumSchema).min(1),
  reviewer: z.string().min(1),
  /** ISO date (YYYY-MM-DD); the reviewer names a person, not a tool. */
  reviewedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  notes: z.string().default(''),
  /**
   * True when the annotator had to make a structural judgement the source text
   * does not settle on its own (fragmentary editorial isnad, a branch that ends
   * at a different narrator, a collective head reconstructed around «كلهم»).
   * The row stays in the set — eval skips nothing — but the number it produces
   * must be read next to this flag until a hadith specialist signs it off
   * (decisions Q3).
   */
  needsReview: z.boolean().default(false),
  /** Why the row is flagged; empty when `needsReview` is false. */
  reviewReasons: z.array(z.string()).default([]),
});

export type GoldRecord = z.infer<typeof GoldRecordSchema>;

/**
 * What `eval:split` and `eval:chain` read. The gold file is JSONL; this is the
 * file-level contract so a stage refuses to evaluate against a broken set.
 */
export const GoldFileSchema = z.object({
  version: z.literal(1),
  records: z.array(GoldRecordSchema).min(1),
});

export type GoldFile = z.infer<typeof GoldFileSchema>;
