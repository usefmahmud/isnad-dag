import { describe, expect, it } from 'vitest';

import { buildGraph } from './build-graph';
import { NotImplementedError } from './errors';
import { extractChain } from './extract-chain';
import { splitIsnad } from './split-isnad';

describe('pipeline stages', () => {
  it.each([
    ['split-isnad', () => splitIsnad({ inputPath: 'in.jsonl', outputPath: 'out.jsonl' })],
    [
      'extract-chain',
      () => extractChain({ inputPath: 'split.jsonl', outputPath: 'chains.jsonl' }),
    ],
    [
      'build-graph',
      () => buildGraph({ inputPath: 'chains.jsonl', outputPath: 'graphs.jsonl' }),
    ],
  ])('%s fails loudly instead of returning empty data', async (_stage, run) => {
    await expect(run()).rejects.toBeInstanceOf(NotImplementedError);
  });
});
