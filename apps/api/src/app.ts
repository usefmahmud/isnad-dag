import { MatnListQuerySchema, MatnListResponseSchema } from '@isnad/shared';
import { Hono } from 'hono';

export const app = new Hono();

app.get('/health', (c) =>
  c.json({ status: 'ok', service: 'isnad-api', time: new Date().toISOString() }),
);

/**
 * Stub of the matn list (PLAN §6). There is no database in M0, so the handler
 * validates the query with the shared schema and returns an empty, correctly
 * shaped page — the contract is real, the data is not there yet.
 */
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

  const { page, limit } = query.data;

  return c.json(
    MatnListResponseSchema.parse({
      items: [],
      page,
      limit,
      total: 0,
    }),
  );
});

app.notFound((c) => c.json({ error: 'not_found' }, 404));
