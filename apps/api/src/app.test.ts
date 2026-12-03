import { MatnListResponseSchema } from '@isnad/shared';
import { describe, expect, it } from 'vitest';

import { app } from './app';

describe('GET /health', () => {
  it('reports the service as up', async () => {
    const response = await app.request('/health');

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ status: 'ok', service: 'isnad-api' });
  });
});

describe('GET /matns', () => {
  it('returns an empty page that matches the shared contract', async () => {
    const response = await app.request('/matns');

    expect(response.status).toBe(200);

    const parsed = MatnListResponseSchema.parse(await response.json());

    expect(parsed.items).toEqual([]);
    expect(parsed.page).toBe(1);
    expect(parsed.limit).toBe(20);
    expect(parsed.total).toBe(0);
  });

  it('applies the page and limit query params', async () => {
    const response = await app.request('/matns?page=2&limit=5');

    await expect(response.json()).resolves.toMatchObject({ page: 2, limit: 5 });
  });

  it('rejects an out-of-range limit', async () => {
    const response = await app.request('/matns?limit=1000');

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ error: 'invalid_query' });
  });

  it('rejects an unknown book filter', async () => {
    const response = await app.request('/matns?book=malik');

    expect(response.status).toBe(400);
  });
});

describe('unknown routes', () => {
  it('answers with a JSON 404', async () => {
    const response = await app.request('/nope');

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({ error: 'not_found' });
  });
});
