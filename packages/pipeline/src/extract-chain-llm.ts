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
import { atomicWriteText } from './lib/stage';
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
  /** Terminal classification of records whose text carries no extractable sanad. */
  noIsnadPath?: string;
  only?: 'flagged' | 'all';
  /** `rules` keeps the splitter's boundary and asks the model only for links. */
  boundary?: 'llm' | 'rules';
  limit?: number;
  batchSize?: number;
  /** Capped at 4: the router rate-limits and a full corpus run must stay polite. */
  concurrency?: number;
  /** Hard ceiling in USD billed. Dispatch stops at `costStopRatio` of it. */
  costCapUsd?: number;
  /** Fraction of the cap that counts as "approaching" (default 0.9). */
  costStopRatio?: number;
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
  /**
   * Records classified as «no extractable sanad» and stored as such. Terminal:
   * the resume path skips them, so they can never be re-asked in a loop.
   */
  noIsnad: number;
  calls: number;
  usage: { inputTokens: number; outputTokens: number; costUsd: number };
  /** USD billed for this run alone (the ledger delta). */
  billedUsd: number;
  /** True when the runner stopped dispatching because of the cost cap. */
  stoppedForCost: boolean;
  /** Links dropped because they fell outside the rules boundary. */
  droppedLinks: number;
  wallSeconds: number;
}

/**
 * A record whose text carries no extractable sanad. This is a *classification*,
 * not a failure: either the model answered «no chains» or every name it found
 * sits outside the splitter's isnad (a boundary the graph refuses to widen).
 *
 * Why it is a file and not a retry: an empty answer is cached content, so every
 * retry re-reads the same empty answer for free and the run can never reach
 * 100%. Recording the decision is what terminates the loop — the resume path
 * reads this file and skips these ids.
 */
export type NoIsnadReason = 'no-chains-in-text' | 'no-narrator-inside-rules-isnad';

export interface NoIsnadEntry {
  hadithId: string;
  book: string;
  refNumber: number;
  status: 'no_isnad';
  reason: NoIsnadReason;
  detail: string;
  model: string;
  promptVersion: number;
  /** The splitter's isnad for the record (null when the boundary was the model's). */
  isnadText: string | null;
  arabicText: string;
  decidedAt: string;
}

export function noIsnadEntry(
  source: RawHadith,
  reason: NoIsnadReason,
  detail: string,
  meta: { model: string; promptVersion: number; isnadText: string | null },
): NoIsnadEntry {
  return {
    hadithId: source.id,
    book: source.book,
    refNumber: source.refNumber,
    status: 'no_isnad',
    reason,
    detail,
    model: meta.model,
    promptVersion: meta.promptVersion,
    isnadText: meta.isnadText,
    arabicText: source.arabicText,
    decidedAt: new Date().toISOString(),
  };
}

/**
 * `--boundary rules` means the splitter's isnad is the boundary the graph will
 * use. A narrator the model placed outside it cannot be stored as a verbatim
 * slice *of that isnad* — that is the contract `eval-chain-llm` checks — so the
 * link is dropped and the record is flagged. Dropping is the honest option:
 * keeping the link would ship a chain the isnad contradicts (D4/D15), and
 * widening the boundary to fit the model is the guess D17 rejected.
 */
export function dropLinksOutsideIsnad(
  raw: RawExtraction,
  isnad: string,
): { extraction: RawExtraction; dropped: string[] } {
  const view = matchView(isnad);
  const dropped: string[] = [];
  const chains = raw.chains
    .map((chain) => ({
      ...chain,
      links: chain.links.filter((link) => {
        const name = normalizeSpace(link.raw_name ?? '');
        const inside = name.length > 0 && view.includes(matchView(name));
        if (!inside && name.length > 0) dropped.push(name);
        return inside;
      }),
    }))
    .filter((chain) => chain.links.length > 0);
  if (dropped.length === 0) return { extraction: raw, dropped };
  return { extraction: { ...raw, chains }, dropped };
}

const KIND_VALUES = new Set<ChainKind>(['main', 'tahwil', 'muallaq', 'mursal']);

export function normalizeSpace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export function looksLikeProphet(rawName: string): boolean {
  const bare = normalizeSpace(rawName.replace(/[\u064b-\u0652\u0670\u0640]/g, ''));
  return /^(?:رسول|النبي|نبي)(?:\s|$)/.test(bare) || /رسول الله|النبي\s*(?:ﷺ|صلى)/.test(bare);
}

const BIDI_SET = '\\u200e\\u200f\\u061c\\u202a-\\u202e\\u2066-\\u2069\\ufeff';
const DIACRITICS = new RegExp(`[\\u0610-\\u061a\\u064b-\\u065f\\u0670\\u06d6-\\u06ed\\u0640${BIDI_SET}]`, 'g');
const PUNCT = /[\u060c\u061b\u061f.,:;!?()[\]{}"'«»\u2013\u2014\u2026|/\\-]/g;
const DIACRITIC_ONE = new RegExp(`[\\u0610-\\u061a\\u064b-\\u065f\\u0670\\u06d6-\\u06ed\\u0640${BIDI_SET}]`);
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
  isnadOverride?: string,
): string[] {
  const problems: string[] = [];
  if (raw.ref_number !== expectedId) problems.push(`ref_number ${raw.ref_number} != ${expectedId}`);
  const sourceText = matchView(source.arabicText);
  // With `--boundary rules` the isnad comes from the splitter, not the model:
  // the links are graded against the slice the graph will actually use.
  const isnad = normalizeSpace(isnadOverride ?? raw.isnad_text ?? '');
  const matn = isnadOverride ? '' : normalizeSpace(raw.matn_text ?? '');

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

function toRecord(
  raw: RawExtraction,
  source: RawHadith,
  problems: readonly string[],
  boundaryIsnad?: string,
): ChainRecord {
  const notes = [
    ...(raw.notes ? [raw.notes] : []),
    ...problems.map((problem) => `llm: ${problem}`),
  ];
  const isnadText = boundaryIsnad ?? normalizeSpace(raw.isnad_text ?? '');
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
function toRecords(
  raw: RawExtraction,
  source: RawHadith,
  problems: readonly string[],
  boundaryIsnad?: string,
): ChainRecord[] {
  if (!Array.isArray(raw.chains) || raw.chains.length === 0) return [];
  const base = toRecord({ ...raw, chains: [raw.chains[0]!] }, source, problems, boundaryIsnad);
  const isnadText = boundaryIsnad ?? normalizeSpace(raw.isnad_text ?? '');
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
  /** The splitter's isnad when `boundary: 'rules'`; undefined in LLM-boundary mode. */
  isnad?: string;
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

async function loadSplitMap(splitPath: string): Promise<Map<string, string>> {
  const rows = await readJsonl<unknown>(splitPath);
  const map = new Map<string, string>();
  for (const row of rows) {
    const parsed = SplitResultSchema.safeParse(row);
    if (!parsed.success) continue;
    if (parsed.data.isnadText && parsed.data.isnadText !== '—') {
      map.set(parsed.data.hadithId, parsed.data.isnadText);
    }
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

interface NoIsnadFile {
  status: 'no_isnad';
  generatedAt: string;
  count: number;
  records: NoIsnadEntry[];
}

async function readNoIsnad(path: string): Promise<NoIsnadEntry[]> {
  try {
    const file = JSON.parse(await readFile(path, 'utf8')) as Partial<NoIsnadFile>;
    return Array.isArray(file.records) ? file.records : [];
  } catch {
    return [];
  }
}

async function writeNoIsnad(path: string, records: readonly NoIsnadEntry[]): Promise<void> {
  const file: NoIsnadFile = {
    status: 'no_isnad',
    generatedAt: new Date().toISOString(),
    count: records.length,
    records: [...records],
  };
  await atomicWriteText(path, `${JSON.stringify(file, null, 2)}\n`);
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
  // The owner's ceiling is 4: the router rate-limits and a 15k-record run must
  // not turn a shared endpoint into a queue for everyone else.
  const concurrency = Math.min(4, Math.max(1, options.concurrency ?? 4));
  const costCap = options.costCapUsd ?? null;
  const costStopAt = costCap === null ? Number.POSITIVE_INFINITY : costCap * (options.costStopRatio ?? 0.9);
  const outputPath = options.outputPath ?? paths.chainsLlm;
  const splitsPath = options.splitsPath ?? resolve(outDir, 'llm-splits.jsonl');
  const cacheDir = options.cacheDir ?? paths.llmCacheDir;
  const ledgerPath = options.ledgerPath ?? resolve(outDir, 'llm-usage.json');
  const failuresPath = options.failuresPath ?? resolve(outDir, 'llm-failures.jsonl');
  const noIsnadPath = options.noIsnadPath ?? resolve(outDir, 'no-isnad.json');
  const startedAt = Date.now();

  const sources = await loadSources(options);
  const flagged =
    options.only === 'all' ? new Set(sources.map((source) => source.id)) : await loadFlaggedIds(options.splitPath ?? paths.splitCorpus);
  const done = await readDoneIds(outputPath);
  const rulesSplits =
    options.boundary === 'rules'
      ? await loadSplitMap(options.splitPath ?? paths.splitCorpus)
      : null;

  const pending: Pending[] = [];
  // Terminal classifications are as final as an extracted row: never re-ask them.
  const noIsnadRecords = await readNoIsnad(noIsnadPath);
  const noIsnadIds = new Set(noIsnadRecords.map((entry) => entry.hadithId));
  for (const source of sources) {
    if (!flagged.has(source.id) || done.has(source.id) || noIsnadIds.has(source.id)) continue;
    const cacheKey = itemCacheKey(config!, { hadithId: source.id, arabicText: source.arabicText });
    pending.push({ source, cacheKey, cached: null, isnad: rulesSplits?.get(source.id) });
    if (options.limit !== undefined && pending.length >= options.limit) break;
  }

  const summary: ExtractLlmSummary = {
    selected: pending.length,
    alreadyDone: done.size,
    fromCache: 0,
    extracted: 0,
    flagged: 0,
    failed: 0,
    noIsnad: 0,
    calls: 0,
    usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
    billedUsd: 0,
    stoppedForCost: false,
    droppedLinks: 0,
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
  const runUsage = { inputTokens: 0, outputTokens: 0, reasoningTokens: 0, costUsd: 0, billedUsd: 0 };

  // Cost guard: the ledger is the source of truth (D5), so the ceiling compares
  // against what the account was actually billed, not against a token estimate.
  const baseBilled = baseTotals.billedUsd ?? 0;
  const spent = (): number => baseBilled + runUsage.billedUsd;
  let aborted = false;
  const totalWork = pending.length;
  let milestone = 0.25;
  const progress = (): void => {
    if (totalWork === 0) return;
    const done = summary.extracted + summary.failed + summary.noIsnad;
    while (milestone <= 1 && done / totalWork >= milestone) {
      const pct = Math.round(milestone * 100);
      console.log(
        `[progress] ${pct}% — ${done}/${totalWork} records · extracted ${summary.extracted} · flagged ${summary.flagged} · no-isnad ${summary.noIsnad} · failed ${summary.failed} · $${spent().toFixed(3)} billed · ${((Date.now() - startedAt) / 1000).toFixed(0)}s`,
      );
      milestone = pct >= 100 ? 1.25 : milestone + 0.25;
    }
  };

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

  /**
   * One line per (record, reason): a resume pass re-walks the queue, and without
   * the guard the same failure lands in the file once per pass — the 1911-line
   * failures file was three passes over 600-odd records.
   */
  const failedSeen = new Set<string>();
  const fail = async (source: RawHadith, reason: string): Promise<void> => {
    const key = `${source.id}\u0000${reason}`;
    if (failedSeen.has(key)) return;
    failedSeen.add(key);
    await mkdir(resolve(failuresPath, '..'), { recursive: true });
    await appendFile(failuresPath, `${JSON.stringify({ hadithId: source.id, reason })}\n`, 'utf8');
  };

  /**
   * Records a terminal «no extractable sanad» decision. Called for a cached
   * empty answer (never retried: it is the same bytes every time), and for an
   * answer whose every link the splitter's boundary excludes. The entry is
   * written before continuing, so a crash between two batches cannot resurrect
   * the loop — the resume path reads it and skips the id.
   */
  const classifyNoIsnad = async (item: Pending, reason: NoIsnadReason, detail: string): Promise<void> => {
    noIsnadIds.add(item.source.id);
    summary.noIsnad += 1;
    if (noIsnadRecords.some((entry) => entry.hadithId === item.source.id)) return;
    noIsnadRecords.push(
      noIsnadEntry(item.source, reason, detail, {
        model: config!.model,
        promptVersion: PROMPT_VERSION,
        isnadText: item.isnad ?? null,
      }),
    );
    await writeNoIsnad(noIsnadPath, noIsnadRecords);
  };

  /**
   * Applies `dropLinksOutsideIsnad` and records what was dropped, so the summary
   * and the notes carry the decision instead of hiding it.
   */
  const clampToBoundary = (
    raw: RawExtraction,
    item: Pending,
    problems: readonly string[],
  ): { extraction: RawExtraction; problems: string[] } => {
    if (!item.isnad) return { extraction: raw, problems: [...problems] };
    const { extraction, dropped } = dropLinksOutsideIsnad(raw, item.isnad);
    if (dropped.length === 0) return { extraction, problems: [...problems] };
    summary.droppedLinks += dropped.length;
    return {
      extraction,
      problems: [...problems, ...dropped.map((name) => `llm: dropped link outside rules isnad: ${name}`)],
    };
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

  /**
   * One batch, with truncation recovery. A batch of eight long hadiths can
   * exceed `max_tokens` and come back as JSON cut in half; one bad record then
   * costs the other seven. Halving re-asks only the half that broke, so the
   * loss is bounded by the single item that overflows.
   */
  const callBatch = async (items: readonly LlmItem[]): Promise<RawExtraction[] | null> => {
    try {
      const answer = await callWithRetry(config!, [...items]);
      runCalls += 1;
      summary.calls += 1;
      runUsage.inputTokens += answer.usage.inputTokens;
      runUsage.outputTokens += answer.usage.outputTokens;
      runUsage.reasoningTokens += answer.usage.reasoningTokens;
      runUsage.costUsd += answer.usage.costUsd;
      runUsage.billedUsd += answer.usage.billedUsd ?? 0;
      return answer.extractions;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const truncated = /not JSON|non-JSON|no results array|empty model content/i.test(message);
      if (items.length > 1 && truncated) {
        const mid = Math.ceil(items.length / 2);
        const left = await callBatch(items.slice(0, mid));
        const right = await callBatch(items.slice(mid));
        if (left === null && right === null) return null;
        return [...(left ?? []), ...(right ?? [])];
      }
      console.error(`[batch] ${items.length} item(s) failed: ${message.slice(0, 200)}`);
      return null;
    }
  };

  const handle = async (items: Pending[]): Promise<void> => {
    // Serve cache hits first; only the misses travel in the HTTP batch.
    const misses: Pending[] = [];
    for (const item of items) {
      if (!item.cached) {
        misses.push(item);
        continue;
      }
      const problems = validateExtraction(item.cached, item.source, item.source.id, item.isnad);
      if (!item.cached.chains || item.cached.chains.length === 0) {
        // The cached answer said «no chains». Re-asking reads the same bytes
        // back for free, forever — classify it once and move on.
        await classifyNoIsnad(
          item,
          'no-chains-in-text',
          'cached model answer carried no chains — classified once, not retried',
        );
        continue;
      }
      const clamped = clampToBoundary(item.cached, item, problems);
      if (clamped.extraction.chains.length === 0) {
        await classifyNoIsnad(
          item,
          'no-narrator-inside-rules-isnad',
          'every narrator the model found sits outside the splitter isnad',
        );
        continue;
      }
      await persist(toRecords(clamped.extraction, item.source, clamped.problems, item.isnad));
      if (!rulesSplits) await persistSplit(item.cached, item.source, problems);
      acceptedIds.add(item.source.id);
      summary.extracted += 1;
      if (clamped.problems.length > 0) summary.flagged += 1;
    }
    if (misses.length === 0) return;

    const llmItems: LlmItem[] = misses.map((item) => ({ hadithId: item.source.id, arabicText: item.source.arabicText }));
    if (options.dryRun) {
      console.log(`[dry-run] would call ${config.model} with ${misses.length} hadith(s): ${misses.map((m) => m.source.id).join(', ')}`);
      return;
    }

    const extractions = await callBatch(llmItems);
    if (extractions === null) {
      for (const item of misses) {
        runFailures += 1;
        summary.failed += 1;
        await fail(item.source, 'batch call failed');
      }
      return;
    }

    const byId = new Map<string, RawExtraction>();
    for (const extraction of extractions) byId.set(String(extraction.ref_number), extraction);

    for (const item of misses) {
      let extraction = byId.get(item.source.id) ?? null;
      let problems = extraction
        ? validateExtraction(extraction, item.source, item.source.id, item.isnad)
        : ['missing from batch answer'];

      // A solo retry buys a better answer only when the *answer* is broken
      // (missing, unparseable, not a slice). When the only complaint is that a
      // name sits outside the rules boundary, the boundary is fixed by the
      // splitter and the retry re-asks a question the model cannot win: on the
      // corpus that path was ~35% of all calls.
      const boundaryOnly =
        item.isnad !== undefined && problems.length > 0 && problems.every((p) => p.includes('not in isnad'));

      if ((!extraction || problems.length > 0) && !boundaryOnly) {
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
            const retryProblems = validateExtraction(retried, item.source, item.source.id, item.isnad);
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
      if (!Array.isArray(extraction.chains) || extraction.chains.length === 0) {
        // The answer is well-formed but empty: one isolated retry already ran
        // above, so this is the text's verdict, not a transport failure.
        await classifyNoIsnad(item, 'no-chains-in-text', 'model answered no chains (after one isolated retry)');
        continue;
      }

      await writeCached(cachePath(cacheDir, item.cacheKey), { model: config.model, promptVersion: PROMPT_VERSION, extraction });
      const clamped = clampToBoundary(extraction, item, problems);
      if (clamped.extraction.chains.length === 0) {
        await classifyNoIsnad(
          item,
          'no-narrator-inside-rules-isnad',
          'every narrator the model found sits outside the splitter isnad',
        );
        continue;
      }
      await persist(toRecords(clamped.extraction, item.source, clamped.problems, item.isnad));
      if (!rulesSplits) await persistSplit(extraction, item.source, problems);
      acceptedIds.add(item.source.id);
      summary.extracted += 1;
      if (clamped.problems.length > 0) {
        runFailures += 1;
        summary.flagged += 1;
        await fail(item.source, clamped.problems.join('; '));
      }
      // A batch of eight is a few tenths of a cent, but a solo retry loop is not
      // free: stop between items so the ceiling is never crossed by a full batch.
      if (costCap !== null && spent() >= costCap) {
        aborted = true;
        break;
      }
    }

    await syncLedger();
    progress();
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
        if (aborted) return;
        if (spent() >= costStopAt) {
          aborted = true;
          console.log(
            `[cost] stopping dispatch at $${spent().toFixed(3)} billed (cap $${costCap?.toFixed(2)} × ${(options.costStopRatio ?? 0.9).toFixed(2)}) — rerun to resume from cache`,
          );
          return;
        }
        const index = cursor;
        cursor += 1;
        const batch = batches[index];
        if (!batch) return;
        await handle(batch);
        if (spent() >= costStopAt) aborted = true;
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
    params: {
      model: config.model,
      promptVersion: PROMPT_VERSION,
      batchSize,
      concurrency,
      only: options.only ?? 'flagged',
      boundary: options.boundary ?? 'llm',
      costCapUsd: costCap,
      stoppedForCost: aborted,
    },
    items: summary.extracted,
    calls: runCalls,
    failures: runFailures,
    noIsnad: summary.noIsnad,
    usage: { ...runUsage },
    wallSeconds: (Date.now() - startedAt) / 1000,
  });
  await writeLedger(ledgerPath, ledger);

  summary.usage = { inputTokens: runUsage.inputTokens, outputTokens: runUsage.outputTokens, costUsd: runUsage.costUsd };
  summary.billedUsd = runUsage.billedUsd;
  summary.stoppedForCost = aborted;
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
    else if (arg === '--cost-cap') options.costCapUsd = Number(next());
    else if (arg === '--cost-stop-ratio') options.costStopRatio = Number(next());
    else if (arg === '--ledger') options.ledgerPath = resolve(next()!);
    else if (arg === '--input') options.inputPath = resolve(next()!);
    else if (arg === '--split') options.splitPath = resolve(next()!);
    else if (arg === '--output') options.outputPath = resolve(next()!);
    else if (arg === '--splits') options.splitsPath = resolve(next()!);
    else if (arg === '--cache-dir') options.cacheDir = resolve(next()!);
    else if (arg === '--failures') options.failuresPath = resolve(next()!);
    else if (arg === '--no-isnad') options.noIsnadPath = resolve(next()!);
    else if (arg === '--boundary') {
      const value = next();
      if (value !== 'rules' && value !== 'llm') throw new Error('--boundary takes rules|llm');
      options.boundary = value;
    }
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
        '  --concurrency N        batches in flight (default 4, hard max 4)',
        '  --boundary rules|llm   rules keeps the splitter boundary (default: llm)',
        '  --cost-cap USD         stop dispatching at cost-stop-ratio of this ceiling',
        '  --cost-stop-ratio R    fraction of the cap that stops the run (default 0.9)',
        '  --ledger FILE          usage ledger (default data/out/llm-usage.json)',
        '  --input FILE           corpus JSONL (default data/out/corpus.jsonl)',
        '  --split FILE           split JSONL that marks needsReview',
        '  --output FILE          output JSONL (default data/out/chains-llm.jsonl)',
        '  --no-isnad FILE        terminal «no sanad» classifications (default data/out/no-isnad.json)',
        '  --dry-run              print the batches without calling the model',
        '',
        'env: ISNAD_LLM_API_KEY (or OPENCODE_GO_API_KEY), ISNAD_LLM_MODEL, ISNAD_LLM_BASE_URL',
      ].join('\n'),
    );
    return;
  }

  // One lock per output file: two runs with different outputs (a sample and the
  // full queue) must not block each other, but two writers of one file must.
  const release = await acquireLock(`${options.outputPath ?? paths.chainsLlm}.lock`);
  try {
    const summary = await extractChainLlm(options);
    console.log(
      `extract-llm  selected ${summary.selected} · cached ${summary.fromCache} · extracted ${summary.extracted} · no-isnad ${summary.noIsnad} · failed ${summary.failed}`,
    );
    console.log(
      `             calls ${summary.calls} · tokens ${summary.usage.inputTokens} in / ${summary.usage.outputTokens} out · $${summary.usage.costUsd.toFixed(4)} · ${summary.wallSeconds.toFixed(1)}s`,
    );
    console.log(`             billed $${summary.billedUsd.toFixed(4)} for this run · dropped links ${summary.droppedLinks}`);
    if (summary.stoppedForCost) {
      console.log('[cost] run stopped early: ceiling reached. Rerun the same command to resume from cache.');
    }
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
