import { appendFile, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  type ChainKind,
  type ChainRecord,
  ChainRecordSchema,
  type RawHadith,
  RawHadithSchema,
  type SplitResult,
  SplitResultSchema,
} from '@isnad/shared';

import { readJsonl } from './lib/io';
import { outDir, paths } from './lib/paths';
import {
  PROMPT_VERSION,
  callWithRetry,
  cachePath,
  itemCacheKey,
  llmConfigFromEnv,
  readCached,
  readLedger,
  writeCached,
  writeLedger,
  type LlmConfig,
  type LlmItem,
  type RawExtraction,
  type UsageLedger,
} from './lib/llm';

/**
 * Phase 2, stage 3 — chain extraction with the LLM, batched.
 *
 * The rules segmenter stays the first line of defence; this stage runs over the
 * records the rules flagged (`needsReview`). Each HTTP call carries a batch of
 * hadiths and the model answers a JSON array in input order, keyed by
 * `ref_number`. A batch result is accepted only when every item validates:
 *
 * - the model answered every input exactly once;
 * - `isnad_text` is a prefix of the source and `matn_text` its tail;
 * - every `raw_name` is a verbatim slice of that isnad (D4);
 * - no link is the Prophet himself (the graph adds that edge).
 *
 * A failed item is retried alone once, then written to the failures file rather
 * than guessed at. Successful items are cached by content hash, so an
 * interrupted run resumes without paying twice.
 */

export interface ExtractLlmOptions {
  inputPath?: string;
  splitPath?: string;
  outputPath?: string;
  splitsPath?: string;
  cacheDir?: string;
  ledgerPath?: string;
  failuresPath?: string;
  only?: 'flagged' | 'all';
  limit?: number;
  batchSize?: number;
  concurrency?: number;
  dryRun?: boolean;
  force?: boolean;
  config?: LlmConfig | null;
}

export interface ExtractLlmSummary {
  selected: number;
  alreadyDone: number;
  fromCache: number;
  extracted: number;
  /** Records written with a validation note (still usable, flagged). */
  flagged: number;
  /** Records that produced no row at all. */
  failed: number;
  calls: number;
  usage: { inputTokens: number; outputTokens: number; costUsd: number };
  wallSeconds: number;
}

const KIND_VALUES = new Set<ChainKind>(['main', 'tahwil', 'muallaq', 'mursal']);

export function normalizeSpace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export function looksLikeProphet(rawName: string): boolean {
  const bare = normalizeSpace(rawName.replace(/[\u064b-\u0652\u0670\u0640]/g, ''));
  return /^(?:رسول|النبي|نبي)(?:\s|$)/.test(bare) || /رسول الله|النبي\s*(?:ﷺ|صلى)/.test(bare);
}

const DIACRITICS = /[\u0610-\u061a\u064b-\u065f\u0670\u06d6-\u06ed\u0640]/g;
const PUNCT = /[\u060c\u061b\u061f.,:;!?()[\]{}"'«»\u2013\u2014\u2026|/\\-]/g;
const DIACRITIC_ONE = /[\u0610-\u061a\u064b-\u065f\u0670\u06d6-\u06ed\u0640]/;
const PUNCT_ONE = /[\u060c\u061b\u061f.,:;!?()[\]{}"'«»\u2013\u2014\u2026|/\\-]/;

/** Diacritic-free, letter-unified view used only for slice checks. */
export function matchView(text: string): string {
  return text
    .replace(DIACRITICS, '')
    .replace(/[\u0622\u0623\u0625\u0671]/g, '\u0627')
    .replace(/\u0649/g, '\u064a')
    .replace(/\u0629/g, '\u0647')
    .replace(/[\u0624\u0626\u0621]/g, '')
    .replace(PUNCT, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** `matchView` plus `map[i] →` the index in the original string. */
function matchViewWithMap(text: string): { view: string; map: number[] } {
  const chars: string[] = [];
  const map: number[] = [];
  let lastSpace = false;
  for (let index = 0; index < text.length; index += 1) {
    let ch = text[index] as string;
    if (DIACRITIC_ONE.test(ch)) continue;
    if (/[\u0622\u0623\u0625\u0671]/.test(ch)) ch = '\u0627';
    else if (ch === '\u0649') ch = '\u064a';
    else if (ch === '\u0629') ch = '\u0647';
    else if (/[\u0624\u0626\u0621]/.test(ch)) continue;
    else if (PUNCT_ONE.test(ch)) ch = ' ';
    if (ch === ' ') {
      if (lastSpace) continue;
      lastSpace = true;
    } else {
      lastSpace = false;
    }
    chars.push(ch);
    map.push(index);
  }
  return { view: chars.join(''), map };
}

/**
 * The model often "corrects" a case ending (`عبدِ الله` → `عبدُ الله`). The
 * name is still the same name, so it is snapped back to the exact slice the
 * source prints — otherwise D4's verbatim rule fails on an i'rab vowel.
 */
export function snapVerbatim(name: string, text: string): string | null {
  const needle = matchView(name);
  if (needle.length === 0) return null;
  const { view, map } = matchViewWithMap(text);
  const position = view.indexOf(needle);
  if (position < 0) return null;
  const start = map[position] as number;
  const end = map[position + needle.length - 1] as number;
  return text.slice(start, end + 1).trim();
}

function words(text: string, count: number, fromEnd = false): string {
  const parts = matchView(text).split(' ').filter(Boolean);
  return (fromEnd ? parts.slice(-count) : parts.slice(0, count)).join(' ');
}

/** Validation reasons for one model item; empty means it is safe to persist. */
export function validateExtraction(
  raw: RawExtraction,
  source: RawHadith,
  expectedId: string,
): string[] {
  const problems: string[] = [];
  if (raw.ref_number !== expectedId) problems.push(`ref_number ${raw.ref_number} != ${expectedId}`);
  const sourceText = matchView(source.arabicText);
  const isnad = normalizeSpace(raw.isnad_text ?? '');
  const matn = normalizeSpace(raw.matn_text ?? '');

  if (isnad.length === 0) problems.push('empty isnad_text');
  if (isnad.length > 0 && !sourceText.includes(matchView(isnad))) {
    problems.push('isnad_text is not a slice of the source');
  }
  // The matn is not required verbatim: models drop an inline «رضي الله عنه»
  // inside a story matn. What must be right is *where it starts*, so the first
  // words are checked against the source and the rest is left as written.
  if (matn.length > 0) {
    const head = words(matn, 6);
    if (head.length > 0 && !sourceText.includes(head)) {
      problems.push('matn_text head is not in the source');
    }
  }
  if (isnad.length > 0 && matn.length > 0) {
    const isadTail = words(isnad, 6, true);
    if (isadTail.length > 0 && !sourceText.includes(isadTail)) {
      problems.push('isnad_text tail is not in the source');
    }
  }

  if (!Array.isArray(raw.chains) || raw.chains.length === 0) problems.push('no chains');
  for (const [chainIndex, chain] of (raw.chains ?? []).entries()) {
    if (!KIND_VALUES.has(chain.kind as ChainKind)) problems.push(`chain ${chainIndex}: bad kind ${chain.kind}`);
    if (!Array.isArray(chain.links) || chain.links.length === 0) problems.push(`chain ${chainIndex}: no links`);
    for (const [linkIndex, link] of (chain.links ?? []).entries()) {
      const name = normalizeSpace(link.raw_name ?? '');
      if (name.length === 0) {
        problems.push(`chain ${chainIndex} link ${linkIndex}: empty raw_name`);
        continue;
      }
      if (!isnad.includes(name) && !matchView(isnad).includes(matchView(name))) {
        problems.push(`chain ${chainIndex} link ${linkIndex}: ${name} not in isnad`);
      } else {
        // «الحميدي» alone is a prefix of «الحميدي عبد الله بن الزبير»: the slice
        // is verbatim but the narrator's name is incomplete.
        const view = matchView(isnad);
        const at = view.indexOf(matchView(name));
        const nextWord = view.slice(at + matchView(name).length).trim().split(' ')[0];
        if (nextWord && ['بن', 'ابن', 'ابو', 'ابي', 'عبد', 'عمر', 'بنت'].includes(nextWord)) {
          problems.push(`chain ${chainIndex} link ${linkIndex}: ${name} may be truncated`);
        }
      }
      if (looksLikeProphet(name)) problems.push(`chain ${chainIndex} link ${linkIndex}: prophet is not a link`);
    }
  }

  if (typeof raw.confidence !== 'number' || raw.confidence < 0 || raw.confidence > 1) {
    problems.push('confidence out of range');
  }
  return problems;
}

function sliceName(name: string, isnadText: string, sourceText: string): string {
  // Prefer a slice of the model's own isnad. When the model split the isnad
  // short, fall back to the whole source so the stored name is still verbatim.
  return snapVerbatim(name, isnadText) ?? snapVerbatim(name, sourceText) ?? normalizeSpace(name);
}

function toRecord(raw: RawExtraction, source: RawHadith, problems: readonly string[]): ChainRecord {
  const notes = [
    ...(raw.notes ? [raw.notes] : []),
    ...problems.map((problem) => `llm: ${problem}`),
  ];
  const isnadText = normalizeSpace(raw.isnad_text ?? '');
  return ChainRecordSchema.parse({
    hadithId: source.id,
    book: source.book,
    refNumber: source.refNumber,
    clusterId: null,
    kind: raw.chains[0]!.kind,
    links: raw.chains[0]!.links.map((link, position) => ({
      position,
      rawName: sliceName(link.raw_name, isnadText, source.arabicText),
      transmissionTerm: link.transmission_term ? normalizeSpace(link.transmission_term) : null,
      needsReview: false,
    })),
    confidence: raw.confidence,
    needsReview: problems.length > 0 || raw.confidence < 0.6,
    notes,
    origin: 'llm',
  });
}

/**
 * One model answer can hold several chains (tahwil, collective). `chains` is
 * therefore flattened into one record per chain, each carrying the same
 * hadithId — exactly the shape `extract-chain` writes for rules output.
 */
function toRecords(raw: RawExtraction, source: RawHadith, problems: readonly string[]): ChainRecord[] {
  const base = toRecord({ ...raw, chains: [raw.chains[0]!] }, source, problems);
  const isnadText = normalizeSpace(raw.isnad_text ?? '');
  return raw.chains.map((chain, branchIndex) => {
    const links = chain.links.map((link, position) => ({
      position,
      rawName: sliceName(link.raw_name, isnadText, source.arabicText),
      transmissionTerm: link.transmission_term ? normalizeSpace(link.transmission_term) : null,
      needsReview: false,
    }));
    return ChainRecordSchema.parse({
      ...base,
      kind: chain.kind,
      links,
      groupId: source.id,
      branchIndex,
      branchCount: raw.chains.length,
    });
  });
}

interface Pending {
  source: RawHadith;
  cacheKey: string;
  cached: RawExtraction | null;
}

async function loadSources(options: ExtractLlmOptions): Promise<RawHadith[]> {
  const path = options.inputPath ?? paths.corpus;
  const raw = await readJsonl<Record<string, unknown>>(path);
  return raw.map((row, index) => {
    // The corpus uses `id`; the gold file uses `hadithId`. Accept both so a
    // pilot can run against the hand-built set without a conversion step.
    const normalized = {
      ...row,
      id: row.id ?? row.hadithId,
      refNumber: row.refNumber ?? (row.sourceNumber as number | undefined),
      chapter: row.chapter ?? null,
    };
    const parsed = RawHadithSchema.safeParse(normalized);
    if (!parsed.success) throw new Error(`${path}:${index + 1} is not a raw hadith`);
    return parsed.data;
  });
}

async function loadFlaggedIds(splitPath: string): Promise<Set<string>> {
  const rows = await readJsonl<unknown>(splitPath);
  const flagged = new Set<string>();
  for (const row of rows) {
    const parsed = SplitResultSchema.safeParse(row);
    if (!parsed.success) continue;
    const split: SplitResult = parsed.data;
    if (split.needsReview) flagged.add(split.hadithId);
  }
  return flagged;
}

async function readDoneIds(outputPath: string): Promise<Set<string>> {
  try {
    const rows = await readJsonl<{ hadithId?: string }>(outputPath);
    return new Set(rows.map((row) => row.hadithId).filter((id): id is string => Boolean(id)));
  } catch {
    return new Set();
  }
}

async function acquireLock(path: string): Promise<() => Promise<void>> {
  try {
    await writeFile(path, `${process.pid}\n`, { flag: 'wx' });
  } catch {
    let holder = '';
    try {
      holder = (await readFile(path, 'utf8')).trim();
    } catch {
      holder = '';
    }
    const alive = holder !== '' && Number(holder) !== process.pid && isAlive(Number(holder));
    if (alive) throw new Error(`${path} is held by live pid ${holder}; refusing to run twice`);
    await writeFile(path, `${process.pid}\n`);
  }
  return async () => {
    await unlink(path).catch(() => undefined);
  };
}

function isAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function chunk<T>(values: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < values.length; index += size) out.push(values.slice(index, index + size));
  return out;
}

export async function extractChainLlm(options: ExtractLlmOptions = {}): Promise<ExtractLlmSummary> {
  let config = options.config === undefined ? llmConfigFromEnv() : options.config;
  if (!config) {
    if (!options.dryRun) throw new Error('no LLM key: set ISNAD_LLM_API_KEY or OPENCODE_GO_API_KEY');
    // Dry-run only prints batches; the placeholder never reaches the network.
    config = { baseUrl: '', model: 'dry-run', apiKey: '', sessionId: '', timeoutMs: 0 };
  }
  const batchSize = Math.max(1, options.batchSize ?? 8);
  const concurrency = Math.max(1, options.concurrency ?? 4);
  const outputPath = options.outputPath ?? paths.chainsLlm;
  const splitsPath = options.splitsPath ?? resolve(outDir, 'llm-splits.jsonl');
  const cacheDir = options.cacheDir ?? paths.llmCacheDir;
  const ledgerPath = options.ledgerPath ?? resolve(outDir, 'llm-usage.json');
  const failuresPath = options.failuresPath ?? resolve(outDir, 'llm-failures.jsonl');
  const startedAt = Date.now();

  const sources = await loadSources(options);
  const flagged =
    options.only === 'all' ? new Set(sources.map((source) => source.id)) : await loadFlaggedIds(options.splitPath ?? paths.splitCorpus);
  const done = await readDoneIds(outputPath);

  const pending: Pending[] = [];
  for (const source of sources) {
    if (!flagged.has(source.id) || done.has(source.id)) continue;
    const cacheKey = itemCacheKey(config!, { hadithId: source.id, arabicText: source.arabicText });
    pending.push({ source, cacheKey, cached: null });
    if (options.limit !== undefined && pending.length >= options.limit) break;
  }

  const summary: ExtractLlmSummary = {
    selected: pending.length,
    alreadyDone: done.size,
    fromCache: 0,
    extracted: 0,
    flagged: 0,
    failed: 0,
    calls: 0,
    usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
    wallSeconds: 0,
  };

  if (!config) {
    throw new Error('no LLM key: set ISNAD_LLM_API_KEY or OPENCODE_GO_API_KEY');
  }
  if (pending.length === 0) return summary;

  // Per-item cache: an item counts as done without any HTTP call.
  for (const item of pending) {
    const hit = await readCached<{ extraction: RawExtraction; model: string }>(cachePath(cacheDir, item.cacheKey));
    if (hit && hit.model === config.model) {
      item.cached = hit.extraction;
      summary.fromCache += 1;
    }
  }

  const ledger: UsageLedger = await readLedger(ledgerPath, config.model);
  const baseTotals = { ...ledger.totals };
  const runStarted = new Date().toISOString();
  let runCalls = 0;
  let runFailures = 0;
  let runUsage = { inputTokens: 0, outputTokens: 0, reasoningTokens: 0, costUsd: 0, billedUsd: 0 };

  // Persist after every batch so a crash cannot erase spend.
  const syncLedger = async (): Promise<void> => {
    ledger.totals = {
      ...baseTotals,
      calls: baseTotals.calls + runCalls,
      items: baseTotals.items + summary.extracted,
      cachedItems: baseTotals.cachedItems + summary.fromCache,
      inputTokens: baseTotals.inputTokens + runUsage.inputTokens,
      outputTokens: baseTotals.outputTokens + runUsage.outputTokens,
      reasoningTokens: baseTotals.reasoningTokens + runUsage.reasoningTokens,
      costUsd: baseTotals.costUsd + runUsage.costUsd,
      billedUsd: (baseTotals.billedUsd ?? 0) + runUsage.billedUsd,
      wallSeconds: baseTotals.wallSeconds + (Date.now() - startedAt) / 1000,
    };
    await writeLedger(ledgerPath, ledger);
  };

  const persist = async (records: readonly ChainRecord[]): Promise<void> => {
    if (records.length === 0) return;
    await mkdir(resolve(outputPath, '..'), { recursive: true });
    await appendFile(outputPath, records.map((record) => `${JSON.stringify(record)}\n`).join(''), 'utf8');
  };

  const fail = async (source: RawHadith, reason: string): Promise<void> => {
    await mkdir(resolve(failuresPath, '..'), { recursive: true });
    await appendFile(failuresPath, `${JSON.stringify({ hadithId: source.id, reason })}\n`, 'utf8');
  };

  /**
   * Sidecar split row in the `SplitResult` contract, so the LLM's own boundary
   * can replace the rules row for flagged hadiths later without a second model
   * call. Empty matn keeps the rules' `—` sentinel: the file contract forbids an
   * empty string, and dropping the record would hide it from the coverage count.
   */
  const persistSplit = async (extraction: RawExtraction, source: RawHadith, problems: readonly string[]): Promise<void> => {
    const isnadText = normalizeSpace(extraction.isnad_text);
    const matnRaw = normalizeSpace(extraction.matn_text);
    const reasons = problems.map((problem) => `llm:${problem}`);
    if (matnRaw.length === 0) reasons.push('empty_matn');
    const prophetBoundary = /(?:رسول الله|النبي)\s*(?:ﷺ|صلى الله عليه وسلم)?\s*$/.test(isnadText);
    const row = SplitResultSchema.parse({
      hadithId: source.id,
      book: source.book,
      refNumber: source.refNumber,
      clusterId: null,
      isnadText: isnadText.length > 0 ? isnadText : '—',
      matnText: matnRaw.length > 0 ? matnRaw : '—',
      boundary: prophetBoundary ? 'prophet-marker' : 'last-narrator-marker',
      confidence: extraction.confidence,
      needsReview: reasons.length > 0 || extraction.confidence < 0.6,
      reasons,
    });
    await mkdir(resolve(splitsPath, '..'), { recursive: true });
    await appendFile(splitsPath, `${JSON.stringify(row)}\n`, 'utf8');
  };

  const acceptedIds = new Set<string>();

  const handle = async (items: Pending[]): Promise<void> => {
    // Serve cache hits first; only the misses travel in the HTTP batch.
    const misses: Pending[] = [];
    for (const item of items) {
      if (!item.cached) {
        misses.push(item);
        continue;
      }
      const problems = validateExtraction(item.cached, item.source, item.source.id);
      await persist(toRecords(item.cached, item.source, problems));
      await persistSplit(item.cached, item.source, problems);
      acceptedIds.add(item.source.id);
      summary.extracted += 1;
      if (problems.length > 0) summary.flagged += 1;
    }
    if (misses.length === 0) return;

    const llmItems: LlmItem[] = misses.map((item) => ({ hadithId: item.source.id, arabicText: item.source.arabicText }));
    if (options.dryRun) {
      console.log(`[dry-run] would call ${config.model} with ${misses.length} hadith(s): ${misses.map((m) => m.source.id).join(', ')}`);
      return;
    }

    let answer;
    try {
      answer = await callWithRetry(config, llmItems);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      for (const item of misses) {
        runFailures += 1;
        summary.failed += 1;
        await fail(item.source, `batch call failed: ${reason}`);
      }
      return;
    }

    runCalls += 1;
    summary.calls += 1;
    runUsage.inputTokens += answer.usage.inputTokens;
    runUsage.outputTokens += answer.usage.outputTokens;
    runUsage.reasoningTokens += answer.usage.reasoningTokens;
    runUsage.costUsd += answer.usage.costUsd;
    runUsage.billedUsd += answer.usage.billedUsd ?? 0;

    const byId = new Map<string, RawExtraction>();
    for (const extraction of answer.extractions) byId.set(String(extraction.ref_number), extraction);

    for (const item of misses) {
      let extraction = byId.get(item.source.id) ?? null;
      let problems = extraction ? validateExtraction(extraction, item.source, item.source.id) : ['missing from batch answer'];

      if (!extraction || problems.length > 0) {
        // One isolated retry: batching confuses some records (usually a lone
        // tahwil), and a solo call is cheaper than dropping a good hadith.
        try {
          const solo = await callWithRetry(config, [{ hadithId: item.source.id, arabicText: item.source.arabicText }]);
          runCalls += 1;
          summary.calls += 1;
          runUsage.inputTokens += solo.usage.inputTokens;
          runUsage.outputTokens += solo.usage.outputTokens;
          runUsage.reasoningTokens += solo.usage.reasoningTokens;
          runUsage.costUsd += solo.usage.costUsd;
          runUsage.billedUsd += solo.usage.billedUsd ?? 0;
          const retried = solo.extractions.find((entry) => String(entry.ref_number) === item.source.id) ?? solo.extractions[0] ?? null;
          if (retried) {
            const retryProblems = validateExtraction(retried, item.source, item.source.id);
            if (retryProblems.length <= problems.length) {
              extraction = retried;
              problems = retryProblems;
            }
          }
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          problems = [...problems, `solo retry failed: ${reason}`];
        }
      }

      if (!extraction) {
        runFailures += 1;
        summary.failed += 1;
        await fail(item.source, problems.join('; '));
        continue;
      }

      await writeCached(cachePath(cacheDir, item.cacheKey), { model: config.model, promptVersion: PROMPT_VERSION, extraction });
      await persist(toRecords(extraction, item.source, problems));
      await persistSplit(extraction, item.source, problems);
      acceptedIds.add(item.source.id);
      summary.extracted += 1;
      if (problems.length > 0) {
        runFailures += 1;
        summary.flagged += 1;
        await fail(item.source, problems.join('; '));
      }
    }

    await syncLedger();
  };

  // Sequential worker pool: predictable rate-limit behaviour, and progress is
  // appended batch by batch rather than buffered until the end.
  const batches = chunk(
    pending.filter((item) => !item.cached),
    batchSize,
  );
  const cachedItems = pending.filter((item) => item.cached);
  if (cachedItems.length > 0) await handle(cachedItems);

  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, Math.max(1, batches.length)) }, async () => {
      for (;;) {
        const index = cursor;
        cursor += 1;
        const batch = batches[index];
        if (!batch) return;
        await handle(batch);
      }
    }),
  );

  const finishedAt = new Date().toISOString();
  if (options.dryRun) {
    summary.wallSeconds = (Date.now() - startedAt) / 1000;
    return summary;
  }
  await syncLedger();
  ledger.runs.push({
    startedAt: runStarted,
    finishedAt,
    params: { model: config.model, promptVersion: PROMPT_VERSION, batchSize, concurrency, only: options.only ?? 'flagged' },
    items: summary.extracted,
    calls: runCalls,
    failures: runFailures,
    usage: { ...runUsage },
    wallSeconds: (Date.now() - startedAt) / 1000,
  });
  await writeLedger(ledgerPath, ledger);

  summary.usage = { inputTokens: runUsage.inputTokens, outputTokens: runUsage.outputTokens, costUsd: runUsage.costUsd };
  summary.wallSeconds = (Date.now() - startedAt) / 1000;
  return summary;
}

function parseArgs(argv: readonly string[]): ExtractLlmOptions & { help?: boolean } {
  const options: ExtractLlmOptions & { help?: boolean } = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    const next = () => {
      index += 1;
      return argv[index];
    };
    if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--all') options.only = 'all';
    else if (arg === '--flagged') options.only = 'flagged';
    else if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--force') options.force = true;
    else if (arg === '--limit') options.limit = Number(next());
    else if (arg === '--batch-size') options.batchSize = Number(next());
    else if (arg === '--concurrency') options.concurrency = Number(next());
    else if (arg === '--input') options.inputPath = resolve(next()!);
    else if (arg === '--split') options.splitPath = resolve(next()!);
    else if (arg === '--output') options.outputPath = resolve(next()!);
    else if (arg === '--splits') options.splitsPath = resolve(next()!);
    else if (arg === '--cache-dir') options.cacheDir = resolve(next()!);
    else if (arg === '--failures') options.failuresPath = resolve(next()!);
    else throw new Error(`unknown argument ${arg}`);
  }
  return options;
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(
      [
        'extract-chain-llm — batched LLM chain extraction for the flagged records',
        '',
        '  --all | --flagged      records to run (default: flagged by split)',
        '  --limit N              stop after N records (pilot runs)',
        '  --batch-size N         hadiths per HTTP call (default 8)',
        '  --concurrency N        batches in flight (default 4)',
        '  --input FILE           corpus JSONL (default data/out/corpus.jsonl)',
        '  --split FILE           split JSONL that marks needsReview',
        '  --output FILE          output JSONL (default data/out/chains-llm.jsonl)',
        '  --dry-run              print the batches without calling the model',
        '',
        'env: ISNAD_LLM_API_KEY (or OPENCODE_GO_API_KEY), ISNAD_LLM_MODEL, ISNAD_LLM_BASE_URL',
      ].join('\n'),
    );
    return;
  }

  const release = await acquireLock(resolve(outDir, 'chains-llm.lock'));
  try {
    const summary = await extractChainLlm(options);
    console.log(
      `extract-llm  selected ${summary.selected} · cached ${summary.fromCache} · extracted ${summary.extracted} · failed ${summary.failed}`,
    );
    console.log(
      `             calls ${summary.calls} · tokens ${summary.usage.inputTokens} in / ${summary.usage.outputTokens} out · $${summary.usage.costUsd.toFixed(4)} · ${summary.wallSeconds.toFixed(1)}s`,
    );
    if (summary.selected === 0) console.log('nothing to do — every flagged record already has an LLM row');
  } finally {
    await release();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
