import { z } from 'zod';

import { BookSchema } from './book';

/** One row of the matn list (PLAN §6: `GET /matns`). */
export const MatnSummarySchema = z.object({
  clusterId: z.number().int().positive(),
  title: z.string(),
  preview: z.string(),
  book: BookSchema,
  hadithNumbers: z.array(z.string()),
  pathsCount: z.number().int().nonnegative(),
});

/** Query string of `GET /matns`; values arrive as strings, so they are coerced. */
export const MatnListQuerySchema = z.object({
  q: z.string().trim().min(1).optional(),
  book: BookSchema.optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const MatnListResponseSchema = z.object({
  items: z.array(MatnSummarySchema),
  page: z.number().int().min(1),
  limit: z.number().int().min(1),
  total: z.number().int().nonnegative(),
});

export type MatnSummary = z.infer<typeof MatnSummarySchema>;
export type MatnListQuery = z.infer<typeof MatnListQuerySchema>;
export type MatnListResponse = z.infer<typeof MatnListResponseSchema>;
