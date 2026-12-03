import { pathToFileURL } from 'node:url';

import { NotImplementedError } from './errors';

export interface ExtractChainOptions {
  /** JSONL produced by `split-isnad`. */
  inputPath: string;
  /** JSONL of ChainExtraction objects (PLAN §6). */
  outputPath: string;
}

/**
 * Phase 1 stage — turn split texts into chains of narrators.
 *
 * One structured-output LLM call per hadith, validated by
 * `ChainExtractionSchema` before anything is written. Names stay verbatim:
 * no spelling correction, no entity linking here.
 */
export async function extractChain(_options: ExtractChainOptions): Promise<never> {
  throw new NotImplementedError('extract-chain');
}

async function main(argv: readonly string[]): Promise<void> {
  const [inputPath, outputPath] = argv;

  if (!inputPath || !outputPath) {
    console.error('usage: extract-chain <split.jsonl> <chains.jsonl>');
    process.exitCode = 1;
    return;
  }

  await extractChain({ inputPath, outputPath });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
