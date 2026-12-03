import { z } from 'zod';

import { BookSchema } from './book';

/**
 * One hadith as numbered in one book (PLAN §3.1).
 *
 * `id` is a stable string key (`"bukhari:1"`) so records can be diffed and
 * referenced across JSONL stages before the database exists.
 */
export const HadithRecordSchema = z.object({
  id: z.string().min(1),
  book: BookSchema,
  number: z.string().min(1),
  arabicText: z.string().min(1),
  isnadText: z.string().nullable(),
  matnText: z.string().nullable(),
  matnNormalized: z.string().nullable(),
  clusterId: z.number().int().positive().nullable(),
});

export type HadithRecord = z.infer<typeof HadithRecordSchema>;
