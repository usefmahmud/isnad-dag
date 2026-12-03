import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  type GraphResponse,
  GraphResponseSchema,
  type MatnSummary,
  MatnSummarySchema,
} from '@isnad/shared';

/**
 * Server-side reader for the slice the pipeline wrote.
 *
 * The web app has no database either (decisions.md D1): it reads `data/out/`
 * directly. When the pipeline has not run yet — CI builds the app before any
 * data exists — every loader returns an empty result and the pages render an
 * explicit empty state instead of failing the build.
 */

export function dataOutDir(): string {
  return process.env.ISNAD_DATA_DIR
    ? resolve(process.env.ISNAD_DATA_DIR, 'out')
    : resolve(process.cwd(), '../../data/out');
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8')) as unknown;
}

function readJsonl(path: string): unknown[] {
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as unknown);
}

export interface HadithText {
  refNumber: number;
  isnadText: string;
  matnText: string;
}

export interface MatnDetail {
  clusterId: number;
  companion: string | null;
  chapter: string | null;
  hadiths: HadithText[];
}

export interface SliceData {
  matns: MatnSummary[];
  graphs: Map<number, GraphResponse>;
  details: Map<number, MatnDetail>;
}

let cache: { data: SliceData; stamp: string } | null = null;

export function loadSlice(): SliceData {
  const dir = dataOutDir();

  let matns: MatnSummary[] = [];
  let graphs: GraphResponse[] = [];
  let splitRows: Array<{ refNumber: number; isnadText: string; matnText: string }> = [];
  let slice:
    | { records: Array<{ clusterId: number; companion: string; chapter: string | null }> }
    | undefined;

  try {
    matns = (readJson(resolve(dir, 'matns.json')) as unknown[]).map((row) =>
      MatnSummarySchema.parse(row),
    );
  } catch {
    matns = [];
  }

  try {
    const file = readJson(resolve(dir, 'graphs.json')) as { graphs?: unknown[] };
    graphs = (file.graphs ?? []).map((row) => GraphResponseSchema.parse(row));
  } catch {
    graphs = [];
  }

  try {
    splitRows = readJsonl(resolve(dir, 'split-20.jsonl')) as Array<{
      refNumber: number;
      isnadText: string;
      matnText: string;
    }>;
  } catch {
    splitRows = [];
  }

  try {
    slice = readJson(resolve(dir, 'slice-20.json')) as {
      records: Array<{ clusterId: number; companion: string; chapter: string | null }>;
    };
  } catch {
    slice = undefined;
  }

  const details = new Map<number, MatnDetail>();
  for (const matn of matns) {
    const record = slice?.records.find((row) => row.clusterId === matn.clusterId);
    details.set(matn.clusterId, {
      clusterId: matn.clusterId,
      companion: record?.companion ?? null,
      chapter: record?.chapter ?? null,
      hadiths: splitRows
        .filter((row) => matn.hadithNumbers.includes(String(row.refNumber)))
        .map((row) => ({
          refNumber: row.refNumber,
          isnadText: row.isnadText,
          matnText: row.matnText,
        })),
    });
  }

  return { matns, graphs: new Map(graphs.map((graph) => [graph.clusterId, graph])), details };
}

/** Cached in dev so a request does not re-read ~100 KB on every navigation. */
export function getSlice(): SliceData {
  const stamp = `${dataOutDir()}`;
  if (cache && cache.stamp === stamp) return cache.data;
  const data = loadSlice();
  cache = { data, stamp };
  return data;
}


export type BookKey = 'bukhari' | 'muslim';
export type SortKey = 'cluster' | 'paths_desc' | 'paths_asc' | 'title' | 'number';

export interface IndexQuery {
  q?: string;
  book?: BookKey | 'all';
  sort?: SortKey;
  page?: number;
  perPage?: number;
}

export interface IndexResult {
  items: MatnSummary[];
  total: number;
  page: number;
  perPage: number;
}

const TASHKEEL_RE = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g;

/** Search key: strips tashkeel, unifies alef/ya/ta-marbuta/hamza and Arabic digits. Never mutates display text. */
export function searchKey(input: string): string {
  return input
    .replace(TASHKEEL_RE, '')
    .replace(/[\u0622\u0623\u0625\u0671]/g, '\u0627')
    .replace(/\u0649/g, '\u064A')
    .replace(/\u0629/g, '\u0647')
    .replace(/[\u0624\u0626]/g, '\u0621')
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

interface IndexRow {
  matn: MatnSummary;
  haystack: string;
}

let indexCache: { rows: IndexRow[]; stamp: string } | null = null;

/** The searchable index: summaries plus a normalised haystack built once per process. */
export function getIndex(): IndexRow[] {
  const stamp = dataOutDir();
  if (indexCache && indexCache.stamp === stamp && indexCache.rows.length > 0) return indexCache.rows;

  const slice = getSlice();
  const rows: IndexRow[] = slice.matns.map((matn) => {
    const detail = slice.details.get(matn.clusterId);
    const text = detail?.hadiths?.map((hadith) => hadith.matnText).join(' ') ?? '';
    return {
      matn,
      haystack: searchKey([matn.title, matn.preview, matn.hadithNumbers.join(' '), text].join(' ')),
    };
  });

  indexCache = { rows, stamp };
  return rows;
}

function firstNumber(matn: MatnSummary): number {
  const parsed = Number.parseInt(matn.hadithNumbers[0] ?? '', 10);
  return Number.isNaN(parsed) ? Number.MAX_SAFE_INTEGER : parsed;
}

/** Server-side search, filter, sort and page over the whole index. */
export function queryIndex(query: IndexQuery): IndexResult {
  const q = searchKey(query.q ?? '');
  const book = query.book ?? 'all';
  const sort = query.sort ?? 'cluster';
  const page = Math.max(1, query.page ?? 1);
  const perPage = Math.min(200, Math.max(10, query.perPage ?? 40));

  let rows = getIndex();
  if (book !== 'all') rows = rows.filter((row) => row.matn.book === book);
  if (q) {
    const terms = q.split(' ').filter(Boolean);
    rows = rows.filter((row) => terms.every((term) => row.haystack.includes(term)));
  }

  const sorted = [...rows];
  switch (sort) {
    case 'paths_desc':
      sorted.sort((a, b) => b.matn.pathsCount - a.matn.pathsCount || a.matn.clusterId - b.matn.clusterId);
      break;
    case 'paths_asc':
      sorted.sort((a, b) => a.matn.pathsCount - b.matn.pathsCount || a.matn.clusterId - b.matn.clusterId);
      break;
    case 'title':
      sorted.sort((a, b) => a.matn.title.localeCompare(b.matn.title, 'ar'));
      break;
    case 'number':
      sorted.sort((a, b) => firstNumber(a.matn) - firstNumber(b.matn) || a.matn.clusterId - b.matn.clusterId);
      break;
    default:
      sorted.sort((a, b) => a.matn.clusterId - b.matn.clusterId);
  }

  const start = (page - 1) * perPage;
  return {
    items: sorted.slice(start, start + perPage).map((row) => row.matn),
    total: sorted.length,
    page,
    perPage,
  };
}
