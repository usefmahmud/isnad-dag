import { createHash } from 'node:crypto';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { SplitResultSchema, type SplitResult } from '@isnad/shared';

import { loadGold } from './eval/lib';
import { resolveBoundary } from './lib/boundary';
import {
  FEWSHOT_PROMPT_VERSION,
  buildFewshotSystemPrompt,
  type FewshotExample,
} from './lib/fewshot-boundary';
import {
  callWithRetry,
  llmConfigFromEnv,
  readLedger,
  writeLedger,
  type LlmItem,
  type LlmUsage,
  type UsageLedger,
} from './lib/llm';
import { outDir, paths } from './lib/paths';
import { snapCut } from './lib/snap';
import { splitHadith } from './split-isnad';

/**
 * `split:llm` — decide the isnad/matn boundary with the LLM, few-shot.
 *
 * Why a separate stage from `extract:llm`: the boundary is one number per
 * hadith, and the prompt that answers only that question is small, cacheable and
 * cheap to re-run. Chains stay in `extract-chain-llm`; mixing them in here
 * tripled the answer length and (measured on the offsets prompt) did not help
 * the boundary.
 *
 * The model's answer is a *hint*: `matn_start_hint` is located in a normalised
 * view of the source and the cut is taken from the ORIGINAL string, so every
 * row is a true slice of the source even when the model re-typed a word. When
 * neither the hint nor the offset can be located, the row is written with
 * `needsReview` and the reason — never guessed at.
 */

export interface SplitLlmOptions {
  /** Input rows: gold (`hadithId`, `arabicText`) or corpus records. */
  inputPath?: string;
  outputPath?: string;
  cacheDir?: string;
  ledgerPath?: string;
  summaryPath?: string;
  /** Gold path used to build the few-shot examples. */
  goldPath?: string;
  fewshotIds?: readonly string[];
  limit?: number;
  batchSize?: number;
  concurrency?: number;
  force?: boolean;
}

export interface SplitLlmSummary {
  records: number;
  fromCache: number;
  called: number;
  locatedBy: Record<string, number>;
  needsReview: number;
  failed: number;
  calls: number;
  usage: LlmUsage;
  wallSeconds: number;
}

/** Few-shot set: the hard shapes the rules and the prose prompt both miss. */
export const DEFAULT_FEWSHOT_IDS = [
  'bukhari:4', // «قال ـ وهو يحدث» aside = matn
  'bukhari:5', // Companion's tafsir = matn
  'bukhari:10', // «قال "» stays with the isnad
  'bukhari:16',
  'bukhari:58', // «يقول» frame, story after it
  'bukhari:65', // editorial dash
  'bukhari:188', // muallaq: «وقال أبو موسى»
  'bukhari:15', // tahwil: last branch decides
  'muslim:38', // «قال قلت يا رسول الله» frame
  'muslim:39', // «أن رجلا سأل رسول الله ﷺ» frame
  'bukhari:2',
  'bukhari:214',
  'muslim:1083',
] as const;

interface InputRow {
  hadithId: string;
  book: 'bukhari' | 'muslim';
  refNumber: number;
  arabicText: string;
}

interface RawBoundaryAnswer {
  ref_number?: string;
  matn_start_offset?: number | null;
  matn_start_hint?: string | null;
  last_narrator?: string | null;
  confidence?: number | null;
  note?: string | null;
}

function fewshotCacheKey(model: string, item: LlmItem): string {
  return createHash('sha256')
    .update(['fewshot-boundary', `v${FEWSHOT_PROMPT_VERSION}`, model, item.hadithId, item.arabicText].join('\u0000'))
    .digest('hex');
}

function cachePath(cacheDir: string, key: string): string {
  return resolve(cacheDir, key.slice(0, 2), `${key}.json`);
}

async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T;
  } catch {
    return null;
  }
}

async function writeJsonAtomic(path: string, value: unknown): Promise<void> {
  const { rename } = await import('node:fs/promises');
  await mkdir(dirname(path), { recursive: true });
  const temp = `${path}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  await rename(temp, path);
}

function chunk<T>(values: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < values.length; index += size) out.push(values.slice(index, index + size));
  return out;
}

async function loadInput(path: string): Promise<InputRow[]> {
  const text = await readFile(path, 'utf8');
  if (path.endsWith('.jsonl')) {
    return text
      .split('\n')
      .filter((line) => line.trim().length > 0)
      .map((line) => {
        const row = JSON.parse(line) as Record<string, unknown>;
        return {
          hadithId: String(row.hadithId ?? row.id),
          book: (row.book ?? 'bukhari') as 'bukhari' | 'muslim',
          refNumber: Number(row.refNumber ?? row.ref_number ?? 1),
          arabicText: String(row.arabicText ?? row.text ?? ''),
        };
      });
  }
  const parsed = JSON.parse(text) as { records?: Array<Record<string, unknown>> } | Array<Record<string, unknown>>;
  const rows = Array.isArray(parsed) ? parsed : (parsed.records ?? []);
  return rows.map((row) => ({
    hadithId: String(row.hadithId ?? row.id),
    book: (row.book ?? 'bukhari') as 'bukhari' | 'muslim',
    refNumber: Number(row.refNumber ?? row.ref_number ?? 1),
    arabicText: String(row.arabicText ?? row.text ?? ''),
  }));
}

function buildExamples(
  gold: ReadonlyArray<{ hadithId: string; arabicText: string; goldCut: number }>,
  ids: readonly string[],
): FewshotExample[] {
  const byId = new Map(gold.map((row) => [row.hadithId, row]));
  const examples: FewshotExample[] = [];
  for (const id of ids) {
    const row = byId.get(id);
    if (!row) throw new Error(`few-shot id ${id} is not in the gold set`);
    examples.push({ hadithId: id, arabicText: row.arabicText, matnStart: row.goldCut });
  }
  return examples;
}

interface Pending {
  item: LlmItem;
  key: string;
  answer: RawBoundaryAnswer | null;
}

/**
 * Rules fallback for a row the model refused to split. The row stays flagged:
 * the LLM did not answer, and a reviewer must know which stage decided.
 */
function rulesFallback(row: InputRow, reason: string, summary: SplitLlmSummary): SplitResult {
  const rules = splitHadith({
    hadithId: row.hadithId,
    book: row.book,
    refNumber: row.refNumber,
    clusterId: 1,
    arabicText: row.arabicText,
  });
  summary.locatedBy['rules-fallback'] = (summary.locatedBy['rules-fallback'] ?? 0) + 1;
  summary.needsReview += 1;
  return SplitResultSchema.parse({
    ...rules,
    clusterId: null,
    needsReview: true,
    reasons: [reason, 'fallback:rules'],
  });
}

export async function splitLlm(options: SplitLlmOptions = {}): Promise<SplitLlmSummary> {
  const config = llmConfigFromEnv();
  if (!config) throw new Error('no LLM key: set ISNAD_LLM_API_KEY or OPENCODE_GO_API_KEY');

  const inputPath = options.inputPath ?? paths.goldSet;
  const outputPath = options.outputPath ?? resolve(outDir, 'llm-splits-fewshot.jsonl');
  const cacheDir = options.cacheDir ?? resolve(outDir, 'llm-cache-fewshot');
  const ledgerPath = options.ledgerPath ?? resolve(outDir, 'llm-usage-fewshot.json');
  const summaryPath = options.summaryPath ?? resolve(outDir, 'llm-splits-fewshot-summary.json');
  const batchSize = Math.max(1, options.batchSize ?? 6);
  const concurrency = Math.max(1, options.concurrency ?? 3);

  const gold = await loadGold(options.goldPath ?? paths.goldSet);
  const examples = buildExamples(gold, options.fewshotIds ?? DEFAULT_FEWSHOT_IDS);
  const systemPrompt = buildFewshotSystemPrompt(examples);

  let rows = await loadInput(inputPath);
  if (options.limit !== undefined) rows = rows.slice(0, options.limit);

  const startedAt = Date.now();
  const pending: Pending[] = rows.map((row) => ({
    item: { hadithId: row.hadithId, arabicText: row.arabicText },
    key: fewshotCacheKey(config.model, { hadithId: row.hadithId, arabicText: row.arabicText }),
    answer: null,
  }));

  const summary: SplitLlmSummary = {
    records: rows.length,
    fromCache: 0,
    called: 0,
    locatedBy: {},
    needsReview: 0,
    failed: 0,
    calls: 0,
    usage: { inputTokens: 0, outputTokens: 0, reasoningTokens: 0, costUsd: 0, billedUsd: 0 },
    wallSeconds: 0,
  };

  // Cache first: a re-run costs nothing and cannot drift.
  const misses: Pending[] = [];
  for (const item of pending) {
    const hit = await readJson<{ model: string; answer: RawBoundaryAnswer }>(cachePath(cacheDir, item.key));
    if (hit && hit.model === config.model) {
      item.answer = hit.answer;
      summary.fromCache += 1;
    } else {
      misses.push(item);
    }
  }

  const ledger: UsageLedger = await readLedger(ledgerPath, config.model);
  const baseTotals = { ...ledger.totals };
  const runUsage: LlmUsage = { inputTokens: 0, outputTokens: 0, reasoningTokens: 0, costUsd: 0, billedUsd: 0 };
  let runCalls = 0;
  let runFailures = 0;

  const syncLedger = async (): Promise<void> => {
    ledger.totals = {
      ...baseTotals,
      calls: baseTotals.calls + runCalls,
      items: baseTotals.items + summary.called,
      cachedItems: baseTotals.cachedItems + summary.fromCache,
      inputTokens: baseTotals.inputTokens + runUsage.inputTokens,
      outputTokens: baseTotals.outputTokens + runUsage.outputTokens,
      reasoningTokens: baseTotals.reasoningTokens + runUsage.reasoningTokens,
      costUsd: baseTotals.costUsd + runUsage.costUsd,
      billedUsd: (baseTotals.billedUsd ?? 0) + (runUsage.billedUsd ?? 0),
      wallSeconds: baseTotals.wallSeconds + (Date.now() - startedAt) / 1000,
    };
    await writeLedger(ledgerPath, ledger);
  };

  const runBatch = async (batch: Pending[]): Promise<void> => {
    if (batch.length === 0) return;
    try {
      const result = await callWithRetry(
        config,
        batch.map((entry) => entry.item),
        fetch,
        5,
        { systemPrompt },
      );
      runCalls += 1;
      summary.calls += 1;
      runUsage.inputTokens += result.usage.inputTokens;
      runUsage.outputTokens += result.usage.outputTokens;
      runUsage.reasoningTokens += result.usage.reasoningTokens;
      runUsage.costUsd += result.usage.costUsd;
      runUsage.billedUsd = (runUsage.billedUsd ?? 0) + (result.usage.billedUsd ?? 0);

      const byRef = new Map<string, RawBoundaryAnswer>();
      for (const answer of result.extractions as unknown as RawBoundaryAnswer[]) {
        if (answer && typeof answer.ref_number === 'string') byRef.set(answer.ref_number, answer);
      }
      for (const entry of batch) {
        const answer = byRef.get(entry.item.hadithId) ?? null;
        if (answer === null) {
          summary.failed += 1;
          await appendFile(
            resolve(outDir, 'llm-splits-fewshot-failures.jsonl'),
            `${JSON.stringify({ hadithId: entry.item.hadithId, reason: 'no answer for this ref_number' })}\n`,
          );
          continue;
        }
        entry.answer = answer;
        summary.called += 1;
        await mkdir(dirname(cachePath(cacheDir, entry.key)), { recursive: true });
        await writeFile(cachePath(cacheDir, entry.key), `${JSON.stringify({ model: config.model, answer })}\n`);
      }
    } catch (error) {
      runFailures += 1;
      summary.failed += batch.length;
      for (const entry of batch) {
        await appendFile(
          resolve(outDir, 'llm-splits-fewshot-failures.jsonl'),
          `${JSON.stringify({
            hadithId: entry.item.hadithId,
            reason: error instanceof Error ? error.message.slice(0, 300) : String(error),
          })}\n`,
        );
      }
    }
    await syncLedger();
  };

  const batches = chunk(misses, batchSize);
  for (let index = 0; index < batches.length; index += concurrency) {
    await Promise.all(batches.slice(index, index + concurrency).map((batch) => runBatch(batch)));
  }

  // Resolve every answer into a verbatim slice, in input order.
  const byId = new Map<string, RawBoundaryAnswer>();
  for (const entry of pending) if (entry.answer) byId.set(entry.item.hadithId, entry.answer);

  const results: SplitResult[] = rows.map((row) => {
    const answer = byId.get(row.hadithId) ?? null;
    const reasons: string[] = [];
    let cut = 0;
    let method = 'none';

    if (answer === null) {
      // The model skipped this record. The rules splitter is the fallback (it is
      // the base implementation, not a guess), and the row is still flagged so a
      // reviewer knows the LLM never answered.
      return rulesFallback(row, 'llm:no_answer', summary);
    } else {
      const resolved = resolveBoundary(row.arabicText, {
        hint: answer.matn_start_hint ?? null,
        offset: typeof answer.matn_start_offset === 'number' ? answer.matn_start_offset : null,
      });
      method = resolved.method;
      cut = resolved.cut;
      for (const problem of resolved.problems) reasons.push(`llm:${problem}`);
      if (resolved.method === 'none') {
        const snapped = typeof answer.matn_start_offset === 'number' ? snapCut(row.arabicText, answer.matn_start_offset) : null;
        if (snapped !== null && snapped > 0 && snapped < row.arabicText.length) {
          cut = snapped;
          method = 'snap';
        } else {
          reasons.push('llm:boundary_not_located');
          cut = 0;
        }
      }
      // «The whole record is isnad» is the model's escape hatch, and on a
      // cross-reference matn («بهذا الإسناد مثله») it is wrong: the rules read
      // that shape correctly, so they decide and the row is flagged.
      if (cut === 0) {
        return rulesFallback(row, 'llm:empty_isnad', summary);
      }
    }

    summary.locatedBy[method] = (summary.locatedBy[method] ?? 0) + 1;

    const isnadText = cut > 0 ? row.arabicText.slice(0, cut).trim() : '';
    const matnText = cut > 0 ? row.arabicText.slice(cut).trim() : row.arabicText.trim();
    if (isnadText.length === 0) reasons.push('empty_isnad');
    if (matnText.length === 0) reasons.push('empty_matn');

    const row2 = {
      hadithId: row.hadithId,
      book: row.book,
      refNumber: row.refNumber,
      clusterId: null,
      isnadText: isnadText.length > 0 ? isnadText : '—',
      matnText: matnText.length > 0 ? matnText : '—',
      boundary: /(?:رسول الله|النبي)\s*(?:ﷺ|صلى الله عليه وسلم)?\s*["«]?$/.test(isnadText)
        ? ('prophet-marker' as const)
        : ('last-narrator-marker' as const),
      confidence:
        typeof answer?.confidence === 'number' && Number.isFinite(answer.confidence)
          ? Math.round(Math.max(0, Math.min(1, answer.confidence)) * 100) / 100
          : reasons.length > 0
            ? 0
            : 0.8,
      needsReview: reasons.length > 0,
      reasons: [...new Set(reasons)],
    };
    if (row2.needsReview) summary.needsReview += 1;
    return SplitResultSchema.parse(row2);
  });

  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, results.map((row) => `${JSON.stringify(row)}\n`).join(''), 'utf8');

  summary.usage = runUsage;
  summary.wallSeconds = round2((Date.now() - startedAt) / 1000);
  const payload = {
    ...summary,
    model: config.model,
    promptVersion: FEWSHOT_PROMPT_VERSION,
    fewshotIds: options.fewshotIds ?? DEFAULT_FEWSHOT_IDS,
    systemPromptChars: systemPrompt.length,
    batchSize,
    concurrency,
    failedBatches: runFailures,
    inputPath,
    outputPath,
    generatedAt: new Date().toISOString(),
  };
  await writeJsonAtomic(summaryPath, payload);
  return summary;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

async function main(): Promise<void> {
  const arg = (name: string): string | undefined => {
    const index = process.argv.indexOf(`--${name}`);
    return index >= 0 ? process.argv[index + 1] : undefined;
  };
  const num = (name: string): number | undefined => {
    const raw = arg(name);
    return raw === undefined ? undefined : Number(raw);
  };

  const summary = await splitLlm({
    inputPath: arg('input'),
    outputPath: arg('output'),
    limit: num('limit'),
    batchSize: num('batch-size'),
    concurrency: num('concurrency'),
    force: process.argv.includes('--force'),
  });
  console.log(
    `split:llm — ${summary.records} records, ${summary.called} called, ${summary.fromCache} cached, ` +
      `${summary.needsReview} flagged, located ${JSON.stringify(summary.locatedBy)}, ` +
      `cost $${summary.usage.costUsd.toFixed(4)}`,
  );
  if (summary.failed > 0) console.log(`  ${summary.failed} failed — see llm-splits-fewshot-failures.jsonl`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
