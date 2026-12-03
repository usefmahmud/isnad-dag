import { pathToFileURL } from 'node:url';

import { NotImplementedError } from './errors';

export interface SplitIsnadOptions {
  /** JSONL of HadithRecord, e.g. `data/raw/bukhari-20.jsonl`. */
  inputPath: string;
  /** JSONL with isnad_text / matn_text filled in, e.g. `data/out/split.jsonl`. */
  outputPath: string;
}

/**
 * Phase 1 stage — split a hadith into its isnad and its matn.
 *
 * Rules first (transmission terms + the tahwil marker), LLM only for the rows
 * the rules cannot split. Reads JSONL, writes JSONL, must stay idempotent.
 */
export async function splitIsnad(_options: SplitIsnadOptions): Promise<never> {
  throw new NotImplementedError('split-isnad');
}

async function main(argv: readonly string[]): Promise<void> {
  const [inputPath, outputPath] = argv;

  if (!inputPath || !outputPath) {
    console.error('usage: split-isnad <input.jsonl> <output.jsonl>');
    process.exitCode = 1;
    return;
  }

  await splitIsnad({ inputPath, outputPath });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
