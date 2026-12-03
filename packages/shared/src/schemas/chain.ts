import { z } from 'zod';

/** Chain shape: a plain chain, a tahwil branch, a mu'allaq, or a mursal chain. */
export const ChainKindSchema = z.enum(['main', 'tahwil', 'muallaq', 'mursal']);

export type ChainKind = z.infer<typeof ChainKindSchema>;

/**
 * One narrator slot inside a chain.
 *
 * `position` counts from the compiler's shaykh (0) towards the Prophet ﷺ, as
 * fixed by PLAN §4. `narratorId` stays null until entity resolution (Phase 3)
 * links the verbatim `rawName` to a narrator record.
 */
export const ChainLinkSchema = z.object({
  position: z.number().int().nonnegative(),
  narratorId: z.number().int().positive().nullable(),
  rawName: z.string().min(1),
  transmissionTerm: z.string().min(1).nullable(),
  confidence: z.number().min(0).max(1),
  needsReview: z.boolean().default(false),
});

export type ChainLink = z.infer<typeof ChainLinkSchema>;
