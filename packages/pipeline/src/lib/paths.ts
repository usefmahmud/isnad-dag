import { resolve } from 'node:path';

/** `<repo>/packages/pipeline/src/lib` → `<repo>` */
export const repoRoot = resolve(import.meta.dirname, '../../../..');

/**
 * Every stage reads and writes under `data/`. `ISNAD_DATA_DIR` exists so tests
 * (and the owner reviewing a different snapshot) can point at a scratch tree.
 */
export const dataDir = process.env.ISNAD_DATA_DIR
  ? resolve(process.env.ISNAD_DATA_DIR)
  : resolve(repoRoot, 'data');

export const rawDir = resolve(dataDir, 'raw');
export const outDir = resolve(dataDir, 'out');
export const curatedDir = resolve(dataDir, 'curated');

export const paths = {
  rawBukhari: resolve(rawDir, 'bukhari.json'),
  slice: resolve(curatedDir, 'slice-20.json'),
  sliceOut: resolve(outDir, 'slice-20.json'),
  split: resolve(outDir, 'split-20.jsonl'),
  splitReview: resolve(outDir, 'split-20.needs-review.json'),
  chains: resolve(outDir, 'chains-20.jsonl'),
  chainsReview: resolve(outDir, 'chains-20.needs-review.json'),
  narratorsIn: resolve(curatedDir, 'narrators.json'),
  chainOverrides: resolve(curatedDir, 'chain-overrides.json'),
  narrators: resolve(outDir, 'narrators-20.json'),
  graphs: resolve(outDir, 'graphs.json'),
  matns: resolve(outDir, 'matns.json'),
} as const;
