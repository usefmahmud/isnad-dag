import { z } from 'zod';

/** The two collections in scope. */
export const BookSchema = z.enum(['bukhari', 'muslim']);

export type Book = z.infer<typeof BookSchema>;
