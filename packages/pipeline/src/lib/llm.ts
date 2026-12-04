import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

/**
 * Client, cache and cost ledger for the M2 chain-extraction LLM pass.
 *
 * Decisions that matter:
 * - one HTTP call carries a *batch* of hadiths, and the model answers one JSON
 *   array in the same order (`ref_number` keeps the mapping explicit);
 * - results are cached per hadith, not per batch, so a retry that isolates one
 *   bad item never re-pays for its neighbours;
 * - every call appends to `data/out/llm-usage.json`, because a cost figure we
 *   did not measure is a guess (decisions D5, PLAN §6).
 */

export const PROMPT_VERSION = 2;

export interface LlmConfig {
  baseUrl: string;
  model: string;
  apiKey: string;
  sessionId: string;
  /** Upper bound for one batch call, milliseconds. */
  timeoutMs: number;
}

export interface LlmItem {
  hadithId: string;
  arabicText: string;
}

export interface LlmUsage {
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  /** USD, from the gateway's `list_cost` when present, else from the price table. */
  costUsd: number;
  /** Gateway-specific: what the current billing plan actually charges. */
  billedUsd: number | null;
}

export interface RawExtraction {
  ref_number: string;
  isnad_text: string;
  matn_text: string;
  chains: Array<{
    kind: string;
    links: Array<{ raw_name: string; transmission_term: string | null }>;
  }>;
  confidence: number;
  notes?: string | null;
}

/** Prices per million tokens, used only when the gateway omits `list_cost`. */
const FALLBACK_PRICE: Record<string, { input: number; output: number }> = {
  'deepseek-v4.1-flash': { input: 0.15, output: 0.6 },
  'deepseek-v4-pro': { input: 0.66, output: 1.98 },
  'qwen3.8-flash': { input: 0.15, output: 0.47 },
  'mimo-v2.6-flash': { input: 0.14, output: 0.28 },
};

export function llmConfigFromEnv(env: NodeJS.ProcessEnv = process.env): LlmConfig | null {
  const apiKey = env.ISNAD_LLM_API_KEY ?? env.OPENCODE_GO_API_KEY ?? '';
  if (!apiKey.trim()) return null;
  return {
    baseUrl: (env.ISNAD_LLM_BASE_URL ?? 'https://opencode.ai/zen/go/v1').replace(/\/+$/, ''),
    model: env.ISNAD_LLM_MODEL ?? 'deepseek-v4.1-flash',
    apiKey: apiKey.trim(),
    sessionId: env.ISNAD_LLM_SESSION ?? 'isnad-dag-pipeline',
    timeoutMs: Number(env.ISNAD_LLM_TIMEOUT_MS ?? 240_000),
  };
}

export function itemCacheKey(config: LlmConfig, item: LlmItem): string {
  return createHash('sha256')
    .update(
      [config.model, `prompt-v${PROMPT_VERSION}`, item.hadithId, item.arabicText].join('\u0000'),
    )
    .digest('hex');
}

export function cachePath(cacheDir: string, key: string): string {
  return resolve(cacheDir, key.slice(0, 2), `${key}.json`);
}

export async function readCached<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T;
  } catch {
    return null;
  }
}

export async function writeCached(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temp = `${path}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(temp, `${JSON.stringify(value)}\n`, 'utf8');
  await rename(temp, path);
}

const SYSTEM_PROMPT = `أنت محرر أسانيد حديثية دقيق. مهمتك: تقسيم نص الحديث إلى إسناد ومتن، واستخراج سلاسل الرواة حرفيًا.
أعد JSON فقط بالشكل:
{"results":[{"ref_number":"<نفس المعرّف>","isnad_text":"...","matn_text":"...","chains":[{"kind":"main|tahwil|muallaq|mursal","links":[{"raw_name":"...","transmission_term":"حدثنا|أخبرنا|عن|سمعت|..."}]}],"confidence":0.0,"notes":"..."}]}

قواعد الإسناد والمتن (الأهم):
1. isnad_text يبدأ من أول كلمة في الإسناد وينتهي بعد آخر راوٍ مذكور فيه، مع لقبه إن وُجد (مثل «رضي الله عنه» أو «صلى الله عليه وسلم» إن كان اللقب لآخر راوٍ).
2. إذا سلّم النص إلى النبي ﷺ بعبارة «قال رسول الله ﷺ» أو «أن النبي ﷺ» أو «سمعت النبي ﷺ يقول» فهذه العبارة من الإسناد، والمتن يبدأ بكلامه ﷺ مباشرة.
3. في متن القصة الذي يبدأ بعد الصحابي («أن الحارث بن هشام سأل…» أو «أنها قالت…») يبدأ المتن من أول كلمة بعد لقب الصحابي؛ لا تُلحق «قال» أو «يقول» أو «أنه» بالمتن.
4. matn_text هو بقية النص بعد الإسناد حرفيًا. إن لم يكن للحديث متن مستقل فاتركه "".

قواعد الرواة:
5. raw_name نسخة حرفية من نص الإسناد بنفس الرسم؛ امسح عنه عبارات الصلاة والرضي والترضي فقط، ولا تُصلح الحركة الإعرابية في آخره ولا تعيد ترتيب كلماته.
6. ترتيب links من شيخ المصنف (أول الإسناد) إلى الصحابي (آخر الإسناد). لا تضع النبي ﷺ أبدًا كحلقة.
7. عند التحويل «ح»: كل فرع سلسلة مستقلة kind = "tahwil". الفرع الأول يبدأ بشيخ المصنف الأول، والفرع الثاني يبدأ بالشيخ الآخر، ثم يتكرر الذيل المشترك (الرواة نحو الصحابي) كاملًا في نهاية كل فرع.
   مثال: «حدثنا محمد بن يوسف، حدثنا سفيان، عن عمرو، عن أنس، ح وحدثنا مسدد، حدثنا يحيى، عن سفيان، عن عمرو، عن أنس»
   ⇒ سلسلتان: [محمد بن يوسف، سفيان، عمرو، أنس] و[مسدد، يحيى، سفيان، عمرو، أنس].
8. الإسناد الجماعي مثل «حدثنا X وY» أو «عن الحسن ومحمد» يُفصَّل إلى سلسلة لكل راوٍ مسمّى، مع تكرار بقية السلسلة كاملة في كل واحدة.
9. الإسناد الذي يبدأ بغير صيغة سماع (قال فلان / عن فلان) kind = "muallaq".
10. التابعي الذي يروي عن النبي ﷺ مباشرة بدون صحابي kind = "mursal".
11. لا تخمّن اسمًا غير مذكور ولا تدمج راويين. لو غامض ضع confidence أقل واذكره في notes.
12. عدد عناصر results يجب أن يساوي عدد الأحاديث المدخلة، بنفس الترتيب ونفس ref_number.`;

export interface PromptOverride {
  /** Replaces the default system prompt (used by the offsets prompt, v3). */
  systemPrompt?: string;
  /** Extra user turn appended after the items (retry instructions). */
  extraUserMessage?: string;
}

export function buildMessages(
  items: readonly LlmItem[],
  override: PromptOverride = {},
): Array<{ role: string; content: string }> {
  const messages: Array<{ role: string; content: string }> = [
    { role: 'system', content: override.systemPrompt ?? SYSTEM_PROMPT },
    {
      role: 'user',
      content: JSON.stringify(items.map((item) => ({ ref_number: item.hadithId, text: item.arabicText }))),
    },
  ];
  if (override.extraUserMessage) {
    messages.push({ role: 'user', content: override.extraUserMessage });
  }
  return messages;
}

export interface CallResult {
  extractions: RawExtraction[];
  usage: LlmUsage;
  wallSeconds: number;
  responseId: string | null;
}

export class LlmHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'LlmHttpError';
  }
}

function priceFor(model: string): { input: number; output: number } {
  return FALLBACK_PRICE[model] ?? { input: 0.15, output: 0.6 };
}

/** One batched HTTP call. Throws LlmHttpError on a non-2xx answer. */
export async function callLlm(
  config: LlmConfig,
  items: readonly LlmItem[],
  fetchImpl: typeof fetch = fetch,
  override: PromptOverride = {},
): Promise<CallResult> {
  const started = Date.now();
  const response = await fetchImpl(`${config.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
      'Content-Type': 'application/json',
      'x-opencode-session': config.sessionId,
    },
    body: JSON.stringify({
      model: config.model,
      messages: buildMessages(items, override),
      response_format: { type: 'json_object' },
      temperature: 0,
      // The extraction is a transcription task, not a puzzle: thinking tokens
      // cost more than they buy and made one batch time out at 8k tokens.
      thinking: { type: 'disabled' },
      max_tokens: 16_000,
    }),
    signal: AbortSignal.timeout(config.timeoutMs),
  });
  const wallSeconds = (Date.now() - started) / 1000;
  const text = await response.text();
  if (!response.ok) {
    throw new LlmHttpError(response.status, `${response.status} ${text.slice(0, 400)}`);
  }
  interface ChatBody {
    id?: string;
    choices?: Array<{ message?: { content?: string } }>;
    usage?: {
      prompt_tokens?: number;
      completion_tokens?: number;
      completion_tokens_details?: { reasoning_tokens?: number };
      opencode?: { list_cost?: number; allowance?: number };
    };
  }
  let body: ChatBody;
  try {
    body = JSON.parse(text) as typeof body;
  } catch {
    throw new LlmHttpError(response.status, `non-JSON answer: ${text.slice(0, 300)}`);
  }
  const content = body?.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || content.trim() === '') {
    throw new LlmHttpError(response.status, 'empty model content');
  }
  let parsed: { results?: unknown };
  try {
    parsed = JSON.parse(content) as typeof parsed;
  } catch {
    throw new LlmHttpError(response.status, `content is not JSON: ${content.slice(0, 300)}`);
  }
  if (!Array.isArray(parsed?.results)) {
    throw new LlmHttpError(response.status, 'JSON has no results array');
  }

  const usageRaw = body?.usage ?? {};
  const inputTokens = Number(usageRaw.prompt_tokens ?? 0);
  const outputTokens = Number(usageRaw.completion_tokens ?? 0);
  const reasoningTokens = Number(usageRaw.completion_tokens_details?.reasoning_tokens ?? 0);
  const gateway = usageRaw.opencode ?? {};
  const listCost = Number(gateway.list_cost ?? NaN);
  const price = priceFor(config.model);
  const costUsd = Number.isFinite(listCost)
    ? listCost
    : (inputTokens * price.input + outputTokens * price.output) / 1_000_000;

  return {
    extractions: parsed.results as RawExtraction[],
    usage: {
      inputTokens,
      outputTokens,
      reasoningTokens,
      costUsd,
      billedUsd: Number.isFinite(Number(gateway.allowance)) ? Number(gateway.allowance) : null,
    },
    wallSeconds,
    responseId: typeof body?.id === 'string' ? body.id : null,
  };
}

export interface UsageLedger {
  schemaVersion: 1;
  model: string;
  promptVersion: number;
  updatedAt: string;
  totals: LlmUsage & { calls: number; items: number; cachedItems: number; wallSeconds: number };
  runs: Array<{
    startedAt: string;
    finishedAt: string;
    params: Record<string, unknown>;
    items: number;
    calls: number;
    failures: number;
    /** Records classified «no extractable sanad» (terminal, not a failure). */
    noIsnad?: number;
    usage: LlmUsage;
    wallSeconds: number;
  }>;
}

export async function readLedger(path: string, model: string): Promise<UsageLedger> {
  const empty: UsageLedger = {
    schemaVersion: 1,
    model,
    promptVersion: PROMPT_VERSION,
    updatedAt: new Date(0).toISOString(),
    totals: {
      calls: 0,
      items: 0,
      cachedItems: 0,
      inputTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      costUsd: 0,
      billedUsd: 0,
      wallSeconds: 0,
    },
    runs: [],
  };
  try {
    const disk = JSON.parse(await readFile(path, 'utf8')) as UsageLedger;
    if (disk.schemaVersion !== 1) return empty;
    return disk;
  } catch {
    return empty;
  }
}

export async function writeLedger(path: string, ledger: UsageLedger): Promise<void> {
  ledger.updatedAt = new Date().toISOString();
  await mkdir(dirname(path), { recursive: true });
  const temp = `${path}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(temp, `${JSON.stringify(ledger, null, 2)}\n`, 'utf8');
  await rename(temp, path);
}

/** Retries only transient failures; a 400 means the request itself is wrong. */
export async function callWithRetry(
  config: LlmConfig,
  items: readonly LlmItem[],
  fetchImpl: typeof fetch = fetch,
  attempts = 5,
  override: PromptOverride = {},
): Promise<CallResult> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await callLlm(config, items, fetchImpl, override);
    } catch (error) {
      lastError = error;
      const status = error instanceof LlmHttpError ? error.status : 0;
      const transient = status === 0 || status === 408 || status === 409 || status === 429 || status >= 500;
      if (!transient || attempt === attempts) break;
      await new Promise((resolve) => setTimeout(resolve, Math.min(2_000 * 2 ** (attempt - 1), 20_000)));
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}
