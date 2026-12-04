import { z } from 'zod';

import { BookSchema } from './book';
import { ChainKindSchema } from './chain';

/**
 * Contracts for the Phase 1 pipeline files under `data/`.
 *
 * These are file-level contracts, not API contracts: they exist so a stage can
 * refuse to write garbage and so a reviewer can tell a rules failure from a
 * hand-correction. Everything is camelCase; the snake_case exception is
 * `ChainExtraction`, which mirrors the LLM prompt in PLAN §6.
 */

/** One hadith as it sits in `data/raw/<book>.json`. */
export const RawHadithSchema = z.object({
  id: z.string().min(1),
  book: BookSchema,
  /** Reference sequence: Bukhari 1..7563 (Fath al-Bari / Zuhair Nasir). */
  refNumber: z.number().int().positive(),
  /**
   * The exact reference label. A handful of Bukhari numbers carry a second
   * report as `402.2`; `refNumber` is the integer sequence, this keeps the
   * suffix so the two records stay distinguishable.
   */
  refLabel: z.string().min(1),
  /** Whatever number the ingested dataset itself uses. */
  sourceNumber: z.number().positive(),
  arabicText: z.string().min(1),
  chapter: z.string().nullable().default(null),
});

export type RawHadith = z.infer<typeof RawHadithSchema>;

/** A matn cluster as hand-curated for the vertical slice (decisions.md D3). */
export const SliceClusterSchema = z.object({
  clusterId: z.number().int().positive(),
  title: z.string().min(1),
  companion: z.string().min(1),
  refNumbers: z.array(z.number().int().positive()).min(1),
  note: z.string().default(''),
});

export const SliceFileSchema = z.object({
  book: BookSchema,
  clusters: z.array(SliceClusterSchema).min(1),
});

export type SliceCluster = z.infer<typeof SliceClusterSchema>;
export type SliceFile = z.infer<typeof SliceFileSchema>;

/** Output of `split-isnad` for one record. */
export const SplitResultSchema = z.object({
  hadithId: z.string().min(1),
  book: BookSchema,
  refNumber: z.number().int().positive(),
  /** Null until the matn-clustering stage (M4) assigns one. */
  clusterId: z.number().int().positive().nullable(),
  isnadText: z.string().min(1),
  matnText: z.string().min(1),
  /**
   * How the boundary was found: the explicit «قال رسول الله / عن النبي» clause,
   * or the last plausible narrator when the report never names the Prophet.
   */
  boundary: z.enum(['prophet-marker', 'last-narrator-marker']).default('prophet-marker'),
  confidence: z.number().min(0).max(1),
  needsReview: z.boolean(),
  /** Machine-readable reasons the rules were unsure; empty when clean. */
  reasons: z.array(z.string()),
});

export type SplitResult = z.infer<typeof SplitResultSchema>;

/** One narrator slot after chain extraction (still unresolved to an id). */
export const ExtractedLinkSchema = z.object({
  position: z.number().int().nonnegative(),
  rawName: z.string().min(1),
  transmissionTerm: z.string().nullable(),
  needsReview: z.boolean().default(false),
});

export type ExtractedLink = z.infer<typeof ExtractedLinkSchema>;

/** One chain row in `data/out/chains-20.jsonl`. */
export const ChainRecordSchema = z.object({
  hadithId: z.string().min(1),
  book: BookSchema,
  refNumber: z.number().int().positive(),
  /** Null until the matn-clustering stage (M4) assigns one. */
  clusterId: z.number().int().positive().nullable(),
  kind: ChainKindSchema,
  /** Ordered from the compiler's shaykh (0) towards the Prophet ﷺ. */
  links: z.array(ExtractedLinkSchema).min(1),
  confidence: z.number().min(0).max(1),
  needsReview: z.boolean(),
  /** Empty, or the reasons the extractor or the reviewer left a flag. */
  notes: z.array(z.string()),
  /** `rules` = untouched extractor output; `llm` = model extraction; `manual` = reviewed correction. */
  origin: z.enum(['rules', 'llm', 'manual']),
  /**
   * Identity of the tahwil group this chain belongs to: every branch printed
   * around one «ح» shares it, so a reviewer can rebuild the record's structure.
   */
  groupId: z.string().min(1).default(''),
  /** 0-based branch index inside the group; 0/1 when there is no tahwil. */
  branchIndex: z.number().int().nonnegative().default(0),
  branchCount: z.number().int().positive().default(1),
});

export type ChainRecord = z.infer<typeof ChainRecordSchema>;

/** One narrator in `data/out/narrators-20.json`. */
export const NarratorEntrySchema = z.object({
  narratorKey: z.string().regex(/^[a-z0-9]+(?:_[a-z0-9]+)*$/),
  canonicalName: z.string().min(1),
  isCompanion: z.boolean(),
  /** Rough tabaqa. 1 = Companion; growing numbers move towards Bukhari's shaykhs. */
  tabaqa: z.number().int().min(1).max(12),
  needsReview: z.boolean().default(false),
  /** Every verbatim form this key was seen under, with the term that introduced it. */
  rawNames: z.array(z.string().min(1)).min(1),
  note: z.string().default(''),
});

export type NarratorEntry = z.infer<typeof NarratorEntrySchema>;

/** The curated narrator table: the manual half of `extract-chain`. */
export const NarratorTableSchema = z.object({
  $comment: z.string().optional(),
  narrators: z.array(NarratorEntrySchema).min(1),
});

export type NarratorTable = z.infer<typeof NarratorTableSchema>;
