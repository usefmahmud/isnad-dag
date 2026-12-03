import { pathToFileURL } from 'node:url';

import type { GraphResponse } from '@isnad/shared';

import { NotImplementedError } from './errors';

export interface BuildGraphOptions {
  /** JSONL of chains with resolved narrator ids. */
  inputPath: string;
  /** Output JSONL, one GraphResponse per matn cluster. */
  outputPath: string;
}

/**
 * Phase 1 stage — collapse the chains of a matn cluster into a DAG.
 *
 * A shared narrator must end up as a single node, repeated edges are merged
 * (keeping every hadith id and transmission term), and the result is checked
 * for cycles before it is written.
 */
export async function buildGraph(_options: BuildGraphOptions): Promise<GraphResponse[]> {
  throw new NotImplementedError('build-graph');
}

async function main(argv: readonly string[]): Promise<void> {
  const [inputPath, outputPath] = argv;

  if (!inputPath || !outputPath) {
    console.error('usage: build-graph <chains.jsonl> <graphs.jsonl>');
    process.exitCode = 1;
    return;
  }

  await buildGraph({ inputPath, outputPath });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
