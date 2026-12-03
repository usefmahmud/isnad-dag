import { z } from 'zod';

import { ChainKindSchema } from './chain';

/**
 * Raw output of the chain-extraction LLM call (PLAN §6).
 *
 * Keys are snake_case on purpose: this object is validated straight against the
 * JSON the model returns, so the prompt and the schema must not drift apart.
 * Convert it to the internal camelCase shapes before persisting it.
 */
export const ChainExtractionSchema = z.object({
  isnad_text: z.string(),
  matn_text: z.string(),
  chains: z
    .array(
      z.object({
        kind: ChainKindSchema,
        /** Ordered from the compiler's shaykh towards the Prophet ﷺ. */
        links: z.array(
          z.object({
            raw_name: z.string().min(1),
            transmission_term: z.string().nullable(),
          }),
        ),
      }),
    )
    .min(1),
  confidence: z.number().min(0).max(1),
  notes: z.string().nullable(),
});

export type ChainExtraction = z.infer<typeof ChainExtractionSchema>;
