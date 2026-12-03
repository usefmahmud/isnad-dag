import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

import { type GraphResponse, GraphResponseSchema, type MatnSummary, MatnSummarySchema } from '@isnad/shared';

/**
 * The API's only data source in M1: the JSON files the pipeline wrote.
 *
 * There is no database before M3 (decisions.md D1), so the whole store is
 * `data/out/graphs.json` plus `data/out/matns.json` plus the split texts. Files
 * are re-read when their mtime changes, which keeps `pnpm dev` honest while the
 * pipeline is re-run.
 */

export interface HadithText {
  refNumber: number;
  isnadText: string;
  matnText: string;
}

export interface MatnDetail {
  clusterId: number;
  title: string;
  book: 'bukhari' | 'muslim';
  companion: string | null;
  hadiths: HadithText[];
}

export interface Dataset {
  matns: MatnSummary[];
  graphs: Map<number, GraphResponse>;
  details: Map<number, MatnDetail>;
}

export const EMPTY_DATASET: Dataset = { matns: [], graphs: new Map(), details: new Map() };

/** `<repo>/data` by default; `ISNAD_DATA_DIR` points tests at a fixture. */
export function defaultDataDir(): string {
  return process.env.ISNAD_DATA_DIR
    ? resolve(process.env.ISNAD_DATA_DIR)
    : resolve(import.meta.dirname, '../../../data');
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8')) as unknown;
}

export function loadDataset(dataDir = defaultDataDir()): Dataset {
  const out = resolve(dataDir, 'out');

  let matns: MatnSummary[] = [];
  let graphs: GraphResponse[] = [];
  let splitRows: Array<{ refNumber: number; isnadText: string; matnText: string }> = [];
  let slice:
    | {
        records: Array<{ clusterId: number; companion: string }>;
      }
    | undefined;

  try {
    matns = (readJson(resolve(out, 'matns.json')) as unknown[]).map((row) => MatnSummarySchema.parse(row));
  } catch {
    matns = [];
  }

  try {
    graphs = ((readJson(resolve(out, 'graphs.json')) as { graphs: unknown[] }).graphs ?? []).map((row) =>
      GraphResponseSchema.parse(row),
    );
  } catch {
    graphs = [];
  }

  try {
    splitRows = readFileSync(resolve(out, 'split-20.jsonl'), 'utf8')
      .split('\n')
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as { refNumber: number; isnadText: string; matnText: string });
  } catch {
    splitRows = [];
  }

  try {
    slice = readJson(resolve(out, 'slice-20.json')) as { records: Array<{ clusterId: number; companion: string }> };
  } catch {
    slice = undefined;
  }

  const details = new Map<number, MatnDetail>();
  for (const matn of matns) {
    const companion =
      slice?.records.find((record) => record.clusterId === matn.clusterId)?.companion ?? null;
    details.set(matn.clusterId, {
      clusterId: matn.clusterId,
      title: matn.title,
      book: matn.book,
      companion,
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

/** Re-reads the files only when one of them changed. */
export function createFileStore(dataDir = defaultDataDir()): { dataset: () => Dataset } {
  const out = resolve(dataDir, 'out');
  const files = ['matns.json', 'graphs.json', 'split-20.jsonl', 'slice-20.json'];

  let cache: Dataset | null = null;
  let stamp = '';

  return {
    dataset: () => {
      const nextStamp = files
        .map((file) => {
          try {
            return String(statSync(resolve(out, file)).mtimeMs);
          } catch {
            return '0';
          }
        })
        .join(':');

      if (cache && stamp === nextStamp) return cache;
      cache = loadDataset(dataDir);
      stamp = nextStamp;
      return cache;
    },
  };
}
