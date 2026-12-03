import { createHash } from 'node:crypto';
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

import { trimVerbatim } from './lib/arabic';
import { resolveBoundary } from './lib/boundary';
import { readJsonl } from './lib/io';
import { outDir, paths } from './lib/paths';
import {
  callWithRetry,
  cachePath,
  llmConfigFromEnv,
  readCached,
  readLedger,
  writeCached,
  writeLedger,
  type LlmConfig,
  type LlmItem,
  type LlmUsage,
  type UsageLedger,
} from './lib/llm';
import {
  OFFSETS_PROMPT_VERSION,
  OFFSETS_SYSTEM_PROMPT,
  nameRetryInstruction,
  type RawExtractionOffsets,
} from './lib/llm-offsets';
import { locateFragment, resolveNameInIsnad } from './lib/snap';
import { structuralRange, trimHandoverPrefix } from './lib/structural';

/**
 * Chain extraction v3 — the model points, the code cuts.
 *
 * v1 asked for `isnad_text`/`matn_text` back and lost 32 of 50 gold records to
 * "matn_text is not a slice of the source": the model had dropped a «رضي الله
 * عنه», normalised an alef or re-typed a word. The content was right; the
 * transport was wrong.
 *
 * v3 asks for a character offset plus a short verbatim hint, and for narrator
 * names only. Everything that must be verbatim is then *sliced from the source*
 * (`resolveBoundary` + `resolveNameInIsnad`), so the invariant holds by
 * construction. The offset disambiguates a hint that repeats; the hint corrects
 * an offset the model miscounted.
 *
 * A name that cannot be located is retried once with an explicit "copy it
 * character for character" instruction, and is otherwise written with
 * `needsReview` rather than guessed (D4, flags-beat-guesses).
 */

export interface ExtractOffsetsOptions {
  inputPath?: string;
  splitPath?: string;
  outputPath?: string;
  splitsPath?: string;
  cacheDir?: string;
  ledgerPath?: string;
  failuresPath?: string;
  only?: 'flagged' | 'all';
  /** Take the boundary from the rules split row instead of the model (default true). */
  adoptSplit?: boolean;
  limit?: number;
  batchSize?: number;
  concurrency?: number;
  dryRun?: boolean;
  config?: LlmConfig | null;
}

export interface ExtractOffsetsSummary {
  selected: number;
  alreadyDone: number;
  fromCache: number;
  extracted: number;
  flagged: number;
  failed: number;
  retried: number;
  calls: number;
  boundaryMethods: Record<string, number>;
  usage: { inputTokens: number; outputTokens: number; costUsd: number };
  wallSeconds: number;
}

const KIND_VALUES = new Set<ChainKind>(['main', 'tahwil', 'muallaq', 'mursal']);
const DIACRITICS = /[\u0610-\u061a\u064b-\u0652\u0670\u0640]/g;

export function normalizeSpace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export function looksLikeProphet(rawName: string): boolean {
  const bare = normalizeSpace(rawName.replace(DIACRITICS, ''));
  return /^(?:رسول|النبي|نبي)(?:\s|$)/.test(bare) || /رسول الله|النبي\s*(?:ﷺ|صلى)/.test(bare);
}

export interface ResolvedLink {
  rawName: string;
  transmissionTerm: string | null;
  /** True when the name was not found in the isnad and is kept unchanged. */
  unresolved: boolean;
  /** Offsets of the resolved name inside `isnadText` (null when unresolved). */
  start: number | null;
  end: number | null;
}

export interface ResolvedChain {
  kind: ChainKind;
  links: ResolvedLink[];
}

export interface ResolvedExtraction {
  isnadText: string;
  matnText: string;
  cut: number;
  method: string;
  chains: ResolvedChain[];
  confidence: number;
  notes: string | null;
  problems: string[];
  missingNames: string[];
}

/**
 * Turns a model answer into source slices. Pure: no IO, so the gold harness can
 * call it on a cached answer without paying twice.
 */
/** First index at or after `index` that is a letter, skipping separators. */
function skipToContent(text: string, index: number): number {
  let cursor = index;
  while (cursor < text.length && !/[\u0621-\u064a]/.test(text[cursor] as string)) cursor += 1;
  return cursor;
}

export interface RulesBoundary {
  isnadText: string;
  matnText: string;
}

export function resolveExtraction(
  raw: RawExtractionOffsets,
  source: RawHadith,
  rules?: RulesBoundary | null,
): ResolvedExtraction {
  const problems: string[] = [];
  const missingNames: string[] = [];
  const confidence =
    typeof raw.confidence === 'number' && raw.confidence >= 0 && raw.confidence <= 1 ? raw.confidence : 0.5;
  if (typeof raw.confidence !== 'number') problems.push('confidence missing');

  const text = source.arabicText;
  const rawChains = Array.isArray(raw.chains) ? raw.chains : [];
  if (rawChains.length === 0) problems.push('no chains');

  // Names are located in the WHOLE source first: a chain is evidence about where
  // the isnad ends, so it must not depend on a boundary the model may have got
  // wrong (D13 — the cut is read off the last narrator).
  const chains: ResolvedChain[] = [];
  const ends: number[] = [];
  for (const [chainIndex, chain] of rawChains.entries()) {
    if (!KIND_VALUES.has(chain.kind as ChainKind)) problems.push(`chain ${chainIndex}: bad kind ${chain.kind}`);
    const links: ResolvedLink[] = [];
    if (!Array.isArray(chain.links) || chain.links.length === 0) problems.push(`chain ${chainIndex}: no links`);
    let cursor = 0;
    for (const [linkIndex, link] of (chain.links ?? []).entries()) {
      const name = normalizeSpace(link.raw_name ?? '');
      if (name.length === 0) {
        problems.push(`chain ${chainIndex} link ${linkIndex}: empty raw_name`);
        continue;
      }
      const hit = resolveNameInIsnad(text, name, Math.max(0, cursor - 1));
      if (hit) {
        cursor = hit.end;
        ends.push(hit.end);
        links.push({
          rawName: hit.rawName,
          transmissionTerm: link.transmission_term ? normalizeSpace(link.transmission_term) : null,
          unresolved: false,
          start: hit.start,
          end: hit.end,
        });
        if (looksLikeProphet(hit.rawName)) problems.push(`chain ${chainIndex} link ${linkIndex}: prophet is not a link`);
        continue;
      }
      // Keep the model's name but say so: dropping a link would invent a chain.
      links.push({
        rawName: name,
        transmissionTerm: link.transmission_term ? normalizeSpace(link.transmission_term) : null,
        unresolved: true,
        start: null,
        end: null,
      });
      missingNames.push(name);
      problems.push(`chain ${chainIndex} link ${linkIndex}: name not found verbatim: ${name}`);
    }
    chains.push({ kind: chain.kind as ChainKind, links });
  }

  // Boundary: the model's hint, clamped into what the chain allows.
  const hint = resolveBoundary(text, { hint: raw.matn_start_hint ?? null, offset: raw.matn_start_offset ?? null });
  let cut = hint.cut;
  let method: string = hint.method;

  // The rules splitter owns the boundary (D15: 0.92 exact on gold-50 against
  // 0.58–0.74 for the model). The model is here for the chains, so its own cut
  // is used only when the rules row is missing or is the `—` sentinel.
  if (rules && rules.matnText !== '—' && rules.matnText.trim().length > 0) {
    // The rules isnad is a trimmed prefix of the source, so its end IS the cut —
    // no text search, no repeated-phrase ambiguity. Only fall back to locating
    // the rules matn when the prefix assumption does not hold.
    const prefix = rules.isnadText;
    if (prefix.length > 0 && text.startsWith(prefix)) {
      cut = skipToContent(text, prefix.length);
      method = 'rules';
    } else {
      const located = locateFragment(text, rules.matnText, { minCoverage: 0.6 });
      if (located) {
        cut = located.start;
        method = 'rules';
      }
    }
  }

  if (method !== 'rules' && (hint.method === 'none' || cut <= 0)) {
    // No usable hint (the model answered "no matn" or pointed at the start): the
    // chains are the remaining evidence, so cut after the last narrator and any
    // handover clause (D13). The structural cut is deliberately NOT used to
    // clamp a present hint — measured on gold-50 it is systematically early,
    // because a model chain often stops at the Companion.
    const structural = structuralRange(text, ends);
    if (structural) {
      cut = structural.max;
      method = 'structural';
    }
  }
  cut = trimHandoverPrefix(text, cut);
  if (cut <= 0) problems.push('empty isnad');
  if (cut >= text.length) problems.push('empty matn');

  const isnadText = trimVerbatim(text.slice(0, cut));
  const matnText = trimVerbatim(text.slice(cut));

  for (const chain of chains) {
    for (const link of chain.links) {
      if (typeof link.end === 'number' && link.end > cut) {
        problems.push(`name after the boundary: ${link.rawName}`);
      }
    }
  }

  return {
    isnadText,
    matnText,
    cut,
    method,
    chains,
    confidence,
    notes: raw.notes ? normalizeSpace(raw.notes) : null,
    problems,
    missingNames,
  };
}

function toRecords(resolved: ResolvedExtraction, source: RawHadith): ChainRecord[] {
  const notes = [
    ...(resolved.notes ? [resolved.notes] : []),
    ...resolved.problems.map((problem) => `llm: ${problem}`),
  ];
  return resolved.chains.map((chain, branchIndex) =>
    ChainRecordSchema.parse({
      hadithId: source.id,
      book: source.book,
      refNumber: source.refNumber,
      clusterId: null,
      kind: chain.kind,
      links: chain.links.map((link, position) => ({
        position,
        rawName: link.rawName,
        transmissionTerm: link.transmissionTerm,
        needsReview: link.unresolved,
      })),
      confidence: resolved.confidence,
      needsReview: resolved.problems.length > 0 || resolved.confidence < 0.6,
      notes,
      origin: 'llm',
      groupId: source.id,
      branchIndex,
      branchCount: resolved.chains.length,
    }),
  );
}

function toSplitRow(resolved: ResolvedExtraction, source: RawHadith): SplitResult {
  const prophetBoundary = /(?:رسول الله|النبي)\s*(?:ﷺ|صلى الله عليه وسلم)?\s*$/.test(resolved.isnadText);
  return SplitResultSchema.parse({
    hadithId: source.id,
    book: source.book,
    refNumber: source.refNumber,
    clusterId: null,
    isnadText: resolved.isnadText.length > 0 ? resolved.isnadText : '—',
    matnText: resolved.matnText.length > 0 ? resolved.matnText : '—',
    boundary: prophetBoundary ? 'prophet-marker' : 'last-narrator-marker',
    confidence: resolved.confidence,
    needsReview: resolved.problems.length > 0 || resolved.confidence < 0.6,
    reasons: resolved.problems.map((problem) => `llm:${problem}`),
  });
}

function cacheKeyFor(config: LlmConfig, item: LlmItem): string {
  return createHash('sha256')
    .update([config.model, `prompt-v${OFFSETS_PROMPT_VERSION}-offsets`, item.hadithId, item.arabicText].join('\u0000'))
    .digest('hex');
}

async function loadSources(inputPath: string): Promise<RawHadith[]> {
  const nodes = await readJsonl<Record<string, unknown>>(inputPath);
  return nodes.map((row, index) => {
    const normalized = {
      ...row,
      id: row.id ?? row.hadithId,
      refNumber: row.refNumber ?? (row.sourceNumber as number | undefined),
      chapter: row.chapter ?? null,
    };
    const parsed = RawHadithSchema.safeParse(normalized);
    if (!parsed.success) throw new Error(`${inputPath}:${index + 1} is not a raw hadith`);
    return parsed.data;
  });
}

async function loadSplitRows(splitPath: string): Promise<Map<string, SplitResult>> {
  const rows = await readJsonl<unknown>(splitPath);
  const map = new Map<string, SplitResult>();
  for (const row of rows) {
    const parsed = SplitResultSchema.safeParse(row);
    if (parsed.success) map.set(parsed.data.hadithId, parsed.data);
  }
  return map;
}

async function readDoneIds(outputPath: string): Promise<Set<string>> {
  try {
    const rows = await readJsonl<{ hadithId?: string }>(outputPath);
    return new Set(rows.map((row) => row.hadithId).filter((id): id is string => Boolean(id)));
  } catch {
    return new Set();
  }
}

function chunk<T>(values: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < values.length; index += size) out.push(values.slice(index, index + size));
  return out;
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
    let alive = false;
    try {
      process.kill(Number(holder), 0);
      alive = true;
    } catch {
      alive = false;
    }
    if (alive) throw new Error(`${path} is held by live pid ${holder}; refusing to run twice`);
    await writeFile(path, `${process.pid}\n`);
  }
  return async () => {
    await unlink(path).catch(() => undefined);
  };
}

export async function extractChainOffsets(options: ExtractOffsetsOptions = {}): Promise<ExtractOffsetsSummary> {
  const config = options.config === undefined ? llmConfigFromEnv() : options.config;
  if (!config) throw new Error('no LLM key: set ISNAD_LLM_API_KEY or OPENCODE_GO_API_KEY');

  const batchSize = Math.max(1, options.batchSize ?? 8);
  const concurrency = Math.max(1, options.concurrency ?? 4);
  const outputPath = options.outputPath ?? resolve(outDir, 'chains-llm-offsets.jsonl');
  const splitsPath = options.splitsPath ?? resolve(outDir, 'llm-splits-offsets.jsonl');
  const cacheDir = options.cacheDir ?? paths.llmCacheDir;
  const ledgerPath = options.ledgerPath ?? resolve(outDir, 'llm-usage-offsets.json');
  const failuresPath = options.failuresPath ?? resolve(outDir, 'llm-failures-offsets.jsonl');
  const startedAt = Date.now();

  const sources = await loadSources(options.inputPath ?? paths.corpus);
  const splitRows = await loadSplitRows(options.splitPath ?? paths.splitCorpus);
  const flagged =
    options.only === 'all'
      ? new Set(sources.map((source) => source.id))
      : new Set([...splitRows.values()].filter((row) => row.needsReview).map((row) => row.hadithId));
  const done = await readDoneIds(outputPath);

  const pending = sources.filter((source) => flagged.has(source.id) && !done.has(source.id));
  const selected = options.limit === undefined ? pending : pending.slice(0, options.limit);

  const summary: ExtractOffsetsSummary = {
    selected: selected.length,
    alreadyDone: done.size,
    fromCache: 0,
    extracted: 0,
    flagged: 0,
    failed: 0,
    retried: 0,
    calls: 0,
    boundaryMethods: {},
    usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
    wallSeconds: 0,
  };
  if (selected.length === 0) return summary;

  const ledger: UsageLedger = await readLedger(ledgerPath, config.model);
  const base = { ...ledger.totals };
  const runUsage: LlmUsage & { billedUsd: number } = {
    inputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    costUsd: 0,
    billedUsd: 0,
  };
  let runCalls = 0;
  let runFailures = 0;

  const syncLedger = async (): Promise<void> => {
    ledger.totals = {
      ...base,
      calls: base.calls + runCalls,
      items: base.items + summary.extracted,
      cachedItems: base.cachedItems + summary.fromCache,
      inputTokens: base.inputTokens + runUsage.inputTokens,
      outputTokens: base.outputTokens + runUsage.outputTokens,
      reasoningTokens: base.reasoningTokens + runUsage.reasoningTokens,
      costUsd: base.costUsd + runUsage.costUsd,
      billedUsd: (base.billedUsd ?? 0) + runUsage.billedUsd,
      wallSeconds: base.wallSeconds + (Date.now() - startedAt) / 1000,
    };
    await writeLedger(ledgerPath, ledger);
  };

  const persist = async (records: readonly ChainRecord[], split: SplitResult): Promise<void> => {
    await mkdir(resolve(outputPath, '..'), { recursive: true });
    await appendFile(outputPath, records.map((record) => `${JSON.stringify(record)}\n`).join(''), 'utf8');
    await appendFile(splitsPath, `${JSON.stringify(split)}\n`, 'utf8');
  };

  const fail = async (source: RawHadith, reason: string): Promise<void> => {
    await mkdir(resolve(failuresPath, '..'), { recursive: true });
    await appendFile(failuresPath, `${JSON.stringify({ hadithId: source.id, reason })}\n`, 'utf8');
  };

  // Only adopt a rules boundary when the caller actually named a split file:
  // adopting the corpus split by default would grade gold records against the
  // corpus splitter's cut.
  const adoptSplit = options.adoptSplit ?? options.splitPath !== undefined;
  const accept = async (raw: RawExtractionOffsets, source: RawHadith): Promise<ResolvedExtraction> => {
    const rules = adoptSplit ? (splitRows.get(source.id) ?? null) : null;
    const resolved = resolveExtraction(raw, source, rules);
    await persist(toRecords(resolved, source), toSplitRow(resolved, source));
    summary.extracted += 1;
    summary.boundaryMethods[resolved.method] = (summary.boundaryMethods[resolved.method] ?? 0) + 1;
    if (resolved.problems.length > 0) {
      summary.flagged += 1;
      runFailures += 1;
      await fail(source, resolved.problems.join('; '));
    }
    return resolved;
  };

  const handle = async (batch: RawHadith[]): Promise<void> => {
    const override = { systemPrompt: OFFSETS_SYSTEM_PROMPT };

    const misses: RawHadith[] = [];
    for (const source of batch) {
      const key = cacheKeyFor(config, { hadithId: source.id, arabicText: source.arabicText });
      const hit = await readCached<{ model: string; raw: RawExtractionOffsets }>(cachePath(cacheDir, key));
      if (hit && hit.model === config.model) {
        summary.fromCache += 1;
        await accept(hit.raw, source);
      } else {
        misses.push(source);
      }
    }
    if (misses.length === 0) return;

    if (options.dryRun) {
      console.log(`[dry-run] would call ${config.model} with ${misses.length} hadith(s): ${misses.map((s) => s.id).join(', ')}`);
      return;
    }

    let answer;
    try {
      answer = await callWithRetry(
        config,
        misses.map((source) => ({ hadithId: source.id, arabicText: source.arabicText })),
        fetch,
        5,
        override,
      );
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      for (const source of misses) {
        summary.failed += 1;
        runFailures += 1;
        await fail(source, `batch call failed: ${reason}`);
      }
      return;
    }

    runCalls += 1;
    summary.calls += 1;
    runUsage.inputTokens += answer.usage.inputTokens;
    runUsage.outputTokens += answer.usage.outputTokens;
    runUsage.costUsd += answer.usage.costUsd;
    runUsage.billedUsd += answer.usage.billedUsd ?? 0;

    const byId = new Map<string, RawExtractionOffsets>();
    for (const extraction of answer.extractions) byId.set(String(extraction.ref_number), extraction);

    for (const source of misses) {
      let raw = byId.get(source.id) ?? null;
      let resolved = raw ? resolveExtraction(raw, source) : null;

      if (!raw || (resolved && resolved.problems.length > 0)) {
        // One isolated retry, with an explicit instruction when a name was not
        // found: batching is where names get rewritten most.
        const missing = resolved?.missingNames ?? [];
        const instruction =
          missing.length > 0
            ? nameRetryInstruction(missing)
            : 'أعد الإجابة الكاملة لنفس الحديث مع الالتزام التام بالشكل المطلوب وبدون أي نص إضافي.';
        summary.retried += 1;
        try {
          const solo = await callWithRetry(
            config,
            [{ hadithId: source.id, arabicText: source.arabicText }],
            fetch,
            5,
            { ...override, extraUserMessage: instruction },
          );
          runCalls += 1;
          summary.calls += 1;
          runUsage.inputTokens += solo.usage.inputTokens;
          runUsage.outputTokens += solo.usage.outputTokens;
          runUsage.costUsd += solo.usage.costUsd;
          runUsage.billedUsd += solo.usage.billedUsd ?? 0;
          const retried = solo.extractions.find((entry) => String(entry.ref_number) === source.id) ?? solo.extractions[0] ?? null;
          if (retried) {
            const retriedResolved = resolveExtraction(retried, source);
            if (!resolved || retriedResolved.problems.length <= resolved.problems.length) {
              raw = retried;
              resolved = retriedResolved;
            }
          }
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          resolved = resolved
            ? { ...resolved, problems: [...resolved.problems, `solo retry failed: ${reason}`] }
            : null;
        }
      }

      if (!raw || !resolved) {
        summary.failed += 1;
        runFailures += 1;
        await fail(source, 'no usable answer after retry');
        continue;
      }

      const key = cacheKeyFor(config, { hadithId: source.id, arabicText: source.arabicText });
      await writeCached(cachePath(cacheDir, key), { model: config.model, promptVersion: OFFSETS_PROMPT_VERSION, raw });
      await accept(raw, source);
    }

    await syncLedger();
  };

  const batches = chunk(selected, batchSize);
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

  await syncLedger();
  ledger.runs.push({
    startedAt: new Date(startedAt).toISOString(),
    finishedAt: new Date().toISOString(),
    params: { model: config.model, promptVersion: OFFSETS_PROMPT_VERSION, batchSize, concurrency, only: options.only ?? 'flagged' },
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

function parseArgs(argv: readonly string[]): ExtractOffsetsOptions & { help?: boolean } {
  const options: ExtractOffsetsOptions & { help?: boolean } = {};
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
    else if (arg === '--limit') options.limit = Number(next());
    else if (arg === '--batch-size') options.batchSize = Number(next());
    else if (arg === '--concurrency') options.concurrency = Number(next());
    else if (arg === '--input') options.inputPath = resolve(next()!);
    else if (arg === '--split') options.splitPath = resolve(next()!);
    else if (arg === '--output') options.outputPath = resolve(next()!);
    else if (arg === '--splits') options.splitsPath = resolve(next()!);
    else throw new Error(`unknown argument ${arg}`);
  }
  return options;
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(
      [
        'extract-chain-llm-offsets — v3 prompt: the model points, the code cuts',
        '',
        '  --all | --flagged      records to run (default: flagged by split)',
        '  --limit N              stop after N records (pilot runs)',
        '  --batch-size N         hadiths per HTTP call (default 8)',
        '  --concurrency N        batches in flight (default 4)',
        '  --input FILE           corpus or gold JSONL',
        '  --output FILE          predictions JSONL',
        '  --splits FILE          boundary rows JSONL',
        '  --dry-run              print the batches without calling the model',
        '',
        'env: ISNAD_LLM_API_KEY (or OPENCODE_GO_API_KEY), ISNAD_LLM_MODEL, ISNAD_LLM_BASE_URL',
      ].join('\n'),
    );
    return;
  }

  const release = await acquireLock(resolve(outDir, 'chains-llm-offsets.lock'));
  try {
    const summary = await extractChainOffsets(options);
    console.log(
      `extract-offsets  selected ${summary.selected} · cached ${summary.fromCache} · extracted ${summary.extracted} · ` +
        `flagged ${summary.flagged} · failed ${summary.failed} · retried ${summary.retried}`,
    );
    console.log(
      `                calls ${summary.calls} · tokens ${summary.usage.inputTokens} in / ${summary.usage.outputTokens} out · ` +
        `$${summary.usage.costUsd.toFixed(4)} · ${summary.wallSeconds.toFixed(1)}s · boundaries ${JSON.stringify(summary.boundaryMethods)}`,
    );
    if (summary.selected === 0) console.log('nothing to do — every selected record already has an offsets row');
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
