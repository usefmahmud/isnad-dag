import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  type GraphResponse,
  GraphResponseSchema,
  type MatnSummary,
  MatnListResponseSchema,
} from '@isnad/shared';
import { describe, expect, it } from 'vitest';

import { createApp } from './app';
import type { Dataset } from './store';

const matns: MatnSummary[] = [
  {
    clusterId: 1,
    title: 'إنما الأعمال بالنيات',
    preview: 'إِنَّمَا الْأَعْمَالُ بِالنِّيَّاتِ…',
    book: 'bukhari',
    hadithNumbers: ['1', '54'],
    pathsCount: 2,
  },
  {
    clusterId: 3,
    title: 'آية المنافق ثلاث',
    preview: 'آيَةُ الْمُنَافِقِ ثَلَاثٌ…',
    book: 'bukhari',
    hadithNumbers: ['33', '2682'],
    pathsCount: 4,
  },
];

const graph: GraphResponse = GraphResponseSchema.parse({
  clusterId: 1,
  title: 'إنما الأعمال بالنيات',
  nodes: [
    { id: 'root:prophet', label: 'النبي ﷺ' },
    { id: 'n:umar_b_alkhattab', label: 'عمر بن الخطاب', isCompanion: true, tabaqa: 1 },
    { id: 'src:bukhari', label: 'البخاري' },
  ],
  edges: [
    {
      from: 'root:prophet',
      to: 'n:umar_b_alkhattab',
      hadithIds: [1, 54],
      terms: ['سمعت', 'عن'],
      kind: 'connected',
      confidence: 0.96,
    },
    {
      from: 'n:umar_b_alkhattab',
      to: 'src:bukhari',
      hadithIds: [1, 54],
      terms: [],
      kind: 'connected',
      confidence: 0.96,
    },
  ],
});

const dataset: Dataset = {
  matns,
  graphs: new Map([[1, graph]]),
  details: new Map([
    [
      1,
      {
        clusterId: 1,
        title: matns[0]!.title,
        book: 'bukhari',
        companion: 'عمر بن الخطاب',
        hadiths: [{ refNumber: 1, isnadText: 'حدثنا الحميدي…', matnText: 'إنما الأعمال بالنيات' }],
      },
    ],
  ]),
};

describe('GET /health', () => {
  it('reports the service as up', async () => {
    const response = await createApp({ dataset: () => dataset }).request('/health');

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ status: 'ok', service: 'isnad-api' });
  });
});

describe('GET /matns', () => {
  const app = createApp({ dataset: () => dataset });

  it('returns the list that matches the shared contract', async () => {
    const response = await app.request('/matns');

    expect(response.status).toBe(200);
    const parsed = MatnListResponseSchema.parse(await response.json());

    expect(parsed.total).toBe(2);
    expect(parsed.items.map((item) => item.clusterId)).toEqual([1, 3]);
  });

  it('filters by title fragment and by hadith number', async () => {
    const byTitle = await app.request(`/matns?q=${encodeURIComponent('منافق')}`);
    await expect(byTitle.json()).resolves.toMatchObject({
      total: 1,
      items: [{ clusterId: 3 }],
    });

    const byNumber = await app.request('/matns?q=54');
    await expect(byNumber.json()).resolves.toMatchObject({
      total: 1,
      items: [{ clusterId: 1 }],
    });
  });

  it('paginates and rejects an out-of-range limit', async () => {
    const response = await app.request('/matns?page=2&limit=1');
    await expect(response.json()).resolves.toMatchObject({ page: 2, limit: 1, total: 2 });

    const invalid = await app.request('/matns?limit=1000');
    expect(invalid.status).toBe(400);
  });

  it('rejects an unknown book filter', async () => {
    const response = await app.request('/matns?book=malik');
    expect(response.status).toBe(400);
  });

  it('serves an empty page when the pipeline has not run', async () => {
    const empty = createApp({
      dataset: () => ({ matns: [], graphs: new Map(), details: new Map() }),
    });
    const response = await empty.request('/matns');

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ items: [], total: 0 });
  });
});

describe('GET /matns/:id and /graph', () => {
  const app = createApp({ dataset: () => dataset });

  it('returns the cluster detail with its verbatim texts', async () => {
    const response = await app.request('/matns/1');

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      clusterId: 1,
      companion: 'عمر بن الخطاب',
      hadiths: [{ refNumber: 1 }],
    });
  });

  it('returns a graph that satisfies GraphResponseSchema', async () => {
    const response = await app.request('/matns/1/graph');

    expect(response.status).toBe(200);
    const parsed = GraphResponseSchema.parse(await response.json());

    expect(parsed.edges[0]?.hadithIds).toEqual([1, 54]);
  });

  it('answers 404 for an unknown cluster and 400 for a non-numeric id', async () => {
    expect((await app.request('/matns/999/graph')).status).toBe(404);
    expect((await app.request('/matns/abc/graph')).status).toBe(400);
  });
});

describe('file store', () => {
  it('reads graphs.json, matns.json and the split rows from a data directory', async () => {
    const root = mkdtempSync(join(tmpdir(), 'isnad-api-'));
    const out = join(root, 'out');
    mkdirSync(out, { recursive: true });

    writeFileSync(join(out, 'matns.json'), JSON.stringify(matns));
    writeFileSync(join(out, 'graphs.json'), JSON.stringify({ graphs: [graph] }));
    writeFileSync(
      join(out, 'split-20.jsonl'),
      `${JSON.stringify({
        refNumber: 1,
        isnadText: 'حدثنا الحميدي',
        matnText: 'إنما الأعمال بالنيات',
      })}\n`,
    );

    const response = await createApp({ dataDir: root }).request('/matns/1');

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      hadiths: [{ refNumber: 1, matnText: 'إنما الأعمال بالنيات' }],
    });
  });
});

describe('unknown routes', () => {
  it('answers with a JSON 404', async () => {
    const response = await createApp({ dataset: () => dataset }).request('/nope');

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({ error: 'not_found' });
  });
});
