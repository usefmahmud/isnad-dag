import { MatnListQuerySchema, MatnListResponseSchema } from '@isnad/shared';
import { Hono } from 'hono';

import { createFileStore, type Dataset } from './store';

/**
 * REST surface of M1 (PLAN §6), served straight from the JSON the pipeline
 * produced. No database (decisions.md D1) and no cache layer beyond the
 * file-mtime store.
 */

export interface AppOptions {
  /** Injected in tests; defaults to the files under `data/out/`. */
  dataset?: () => Dataset;
  /** Used when no `dataset` is injected. */
  dataDir?: string;
}

export function createApp(options: AppOptions = {}): Hono {
  const app = new Hono();
  const store = options.dataset ? { dataset: options.dataset } : createFileStore(options.dataDir);

  app.get('/health', (c) =>
    c.json({ status: 'ok', service: 'isnad-api', time: new Date().toISOString() }),
  );

  app.get('/matns', (c) => {
    const query = MatnListQuerySchema.safeParse({
      q: c.req.query('q'),
      book: c.req.query('book'),
      page: c.req.query('page'),
      limit: c.req.query('limit'),
    });

    if (!query.success) {
      return c.json({ error: 'invalid_query', issues: query.error.issues }, 400);
    }

    const { q, book, page, limit } = query.data;
    const needle = q?.toLowerCase();

    const filtered = store.dataset().matns.filter((matn) => {
      if (book && matn.book !== book) return false;
      if (!needle) return true;
      return (
        matn.title.toLowerCase().includes(needle) ||
        matn.preview.toLowerCase().includes(needle) ||
        matn.hadithNumbers.includes(needle)
      );
    });

    const start = (page - 1) * limit;

    return c.json(
      MatnListResponseSchema.parse({
        items: filtered.slice(start, start + limit),
        page,
        limit,
        total: filtered.length,
      }),
    );
  });

  app.get('/matns/:id', (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id)) return c.json({ error: 'invalid_id' }, 400);

    const detail = store.dataset().details.get(id);
    if (!detail) return c.json({ error: 'not_found' }, 404);

    return c.json(detail);
  });

  app.get('/matns/:id/graph', (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id)) return c.json({ error: 'invalid_id' }, 400);

    const graph = store.dataset().graphs.get(id);
    if (!graph) return c.json({ error: 'not_found' }, 404);

    return c.json(graph);
  });

  app.notFound((c) => c.json({ error: 'not_found' }, 404));

  return app;
}

export const app = createApp();
