import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { RawHadith } from '@isnad/shared';

import { extractChainLlm, noIsnadEntry } from './extract-chain-llm';
import { itemCacheKey, writeCached, type LlmConfig, type RawExtraction } from './lib/llm';

/**
 * The bug these tests pin: an answer that says «no chains» gets cached, and the
 * resume path then re-reads the *same* empty answer every pass. Nothing costs
 * money, nothing fails loudly, and the run never reaches 100% — it loops.
 *
 * The fix is that «no chains» is a terminal classification written to
 * `no-isnad.json`, and the resume path skips ids listed there.
 */

const config: LlmConfig = {
  baseUrl: 'http://127.0.0.1:9', // no server: any real call would throw
  model: 'test-model',
  apiKey: 'test-key',
  sessionId: 'test',
  timeoutMs: 1_000,
};

const source: RawHadith = {
  id: 'bukhari:1848',
  book: 'bukhari',
  refNumber: 1848,
  refLabel: '1848',
  sourceNumber: 1848,
  arabicText:
    'وَعَضَّ رَجُلٌ يَدَ رَجُلٍ ـ يَعْنِي فَانْتَزَعَ ثِنِّيَتَهُ ـ فَأَبْطَلَهُ النَّبِيُّ صلى الله عليه وسلم.',
  chapter: null,
};

let dir = '';

const pathsFor = (base: string) => ({
  input: join(base, 'corpus.jsonl'),
  split: join(base, 'split.jsonl'),
  output: join(base, 'chains-llm.jsonl'),
  cache: join(base, 'cache'),
  ledger: join(base, 'llm-usage.json'),
  failures: join(base, 'failures.jsonl'),
  noIsnad: join(base, 'no-isnad.json'),
});

async function seedEmptyAnswer(base: string): Promise<void> {
  const cached: RawExtraction = {
    ref_number: source.id,
    isnad_text: '',
    matn_text: '',
    chains: [],
    confidence: 0.2,
    notes: 'لا يوجد إسناد في النص',
  };
  const key = itemCacheKey(config, { hadithId: source.id, arabicText: source.arabicText });
  await writeCached(join(base, 'cache', key.slice(0, 2), `${key}.json`), {
    model: config.model,
    promptVersion: 2,
    extraction: cached,
  });
}

async function seed(base: string): Promise<void> {
  const paths = pathsFor(base);
  await mkdir(base, { recursive: true });
  await writeFile(paths.input, `${JSON.stringify(source)}\n`, 'utf8');
  // A rules row whose isnad is the whole fragment: the splitter found no sanad,
  // which is exactly the shape that produced the six stuck records.
  await writeFile(
    paths.split,
    `${JSON.stringify({
      hadithId: source.id,
      book: source.book,
      refNumber: source.refNumber,
      clusterId: null,
      isnadText: source.arabicText,
      matnText: '—',
      boundary: 'prophet-marker',
      confidence: 0.3,
      needsReview: true,
      reasons: ['no_matn_marker'],
    })}\n`,
    'utf8',
  );
  await writeFile(paths.output, '', 'utf8');
  await seedEmptyAnswer(base);
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'isnad-no-isnad-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('no-isnad is a terminal classification, not a retry loop', () => {
  it('classifies a cached empty answer once, with no model call', async () => {
    await seed(dir);
    const paths = pathsFor(dir);

    const summary = await extractChainLlm({
      only: 'all',
      boundary: 'rules',
      inputPath: paths.input,
      splitPath: paths.split,
      outputPath: paths.output,
      cacheDir: paths.cache,
      ledgerPath: paths.ledger,
      failuresPath: paths.failures,
      noIsnadPath: paths.noIsnad,
      config,
    });

    expect(summary.selected).toBe(1);
    expect(summary.fromCache).toBe(1);
    expect(summary.noIsnad).toBe(1);
    expect(summary.failed).toBe(0);
    expect(summary.calls).toBe(0);
    expect(summary.billedUsd).toBe(0);

    const file = JSON.parse(await readFile(paths.noIsnad, 'utf8')) as {
      status: string;
      count: number;
      records: Array<{ hadithId: string; reason: string; status: string }>;
    };
    expect(file.status).toBe('no_isnad');
    expect(file.count).toBe(1);
    expect(file.records[0]).toMatchObject({
      hadithId: source.id,
      status: 'no_isnad',
      reason: 'no-chains-in-text',
    });
  });

  it('does not re-ask the same record on a second pass — the loop terminates', async () => {
    await seed(dir);
    const paths = pathsFor(dir);
    const run = (): ReturnType<typeof extractChainLlm> =>
      extractChainLlm({
        only: 'all',
        boundary: 'rules',
        inputPath: paths.input,
        splitPath: paths.split,
        outputPath: paths.output,
        cacheDir: paths.cache,
        ledgerPath: paths.ledger,
        failuresPath: paths.failures,
        noIsnadPath: paths.noIsnad,
        config,
      });

    const first = await run();
    expect(first.noIsnad).toBe(1);

    const second = await run();
    expect(second.selected).toBe(0);
    expect(second.noIsnad).toBe(0);
    expect(second.failed).toBe(0);
    expect(second.calls).toBe(0);

    // The classification list did not grow: one entry, still one record.
    const file = JSON.parse(await readFile(paths.noIsnad, 'utf8')) as { count: number };
    expect(file.count).toBe(1);
  });

  it('does not repeat a failure reason across passes', async () => {
    await seed(dir);
    const paths = pathsFor(dir);
    // A cached answer with links, none of which the boundary contains: the
    // record is classified, and the failures file stays empty because a
    // classification is not a failure.
    const key = itemCacheKey(config, { hadithId: source.id, arabicText: source.arabicText });
    await writeCached(join(paths.cache, key.slice(0, 2), `${key}.json`), {
      model: config.model,
      promptVersion: 2,
      extraction: {
        ref_number: source.id,
        isnad_text: 'قَالَ أَبُو عَبْدِ اللَّهِ',
        matn_text: '',
        chains: [{ kind: 'main', links: [{ raw_name: 'سُفْيَانُ', transmission_term: 'حدثنا' }] }],
        confidence: 0.6,
        notes: null,
      },
    });

    const summary = await extractChainLlm({
      only: 'all',
      boundary: 'rules',
      inputPath: paths.input,
      splitPath: paths.split,
      outputPath: paths.output,
      cacheDir: paths.cache,
      ledgerPath: paths.ledger,
      failuresPath: paths.failures,
      noIsnadPath: paths.noIsnad,
      config,
    });

    expect(summary.noIsnad).toBe(1);
    expect(summary.calls).toBe(0);
    const file = JSON.parse(await readFile(paths.noIsnad, 'utf8')) as {
      records: Array<{ reason: string }>;
    };
    expect(file.records[0]!.reason).toBe('no-narrator-inside-rules-isnad');
    const failures = await readFile(paths.failures, 'utf8').catch(() => '');
    expect(failures.trim()).toBe('');
  });
});

describe('noIsnadEntry', () => {
  it('keeps the printed text and the reason, so the case can be reviewed later', () => {
    const entry = noIsnadEntry(source, 'no-narrator-inside-rules-isnad', 'every link outside', {
      model: 'test-model',
      promptVersion: 2,
      isnadText: 'قَالَ أَبُو عَبْدِ اللَّهِ',
    });
    expect(entry.status).toBe('no_isnad');
    expect(entry.arabicText).toBe(source.arabicText);
    expect(entry.isnadText).toBe('قَالَ أَبُو عَبْدِ اللَّهِ');
    expect(Number.isNaN(Date.parse(entry.decidedAt))).toBe(false);
  });
});
