import { z } from 'zod';

/** Node ids are namespaced: `n:123`, `root:prophet`, `src:bukhari`. */
export const GraphNodeSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  tabaqa: z.number().int().positive().optional(),
  isCompanion: z.boolean().optional(),
  isMadar: z.boolean().optional(),
  needsReview: z.boolean().optional(),
});

export const GraphEdgeKindSchema = z.enum(['connected', 'muallaq', 'mursal']);

export const GraphEdgeSchema = z.object({
  from: z.string().min(1),
  to: z.string().min(1),
  hadithIds: z.array(z.number().int().positive()),
  terms: z.array(z.string()),
  kind: GraphEdgeKindSchema,
  confidence: z.number().min(0).max(1),
});

/** What `GET /matns/:clusterId/graph` returns (PLAN §5). */
export const GraphResponseSchema = z.object({
  clusterId: z.number().int().positive(),
  title: z.string(),
  nodes: z.array(GraphNodeSchema),
  edges: z.array(GraphEdgeSchema),
});

export type GraphNode = z.infer<typeof GraphNodeSchema>;
export type GraphEdge = z.infer<typeof GraphEdgeSchema>;
export type GraphEdgeKind = z.infer<typeof GraphEdgeKindSchema>;
export type GraphResponse = z.infer<typeof GraphResponseSchema>;
