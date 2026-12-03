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
