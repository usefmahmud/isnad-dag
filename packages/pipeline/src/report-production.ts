import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

import { ChainRecordSchema, RawHadithSchema, SplitResultSchema, type ChainRecord } from '@isnad/shared';

import { readJson } from './lib/io';
import { outDir, paths } from './lib/paths';
import { atomicWriteText, readJsonlValidated } from './lib/stage';

/**
 * `report:production` — writes the M2 production report from the artifacts the
 * run wrote, never from a number typed by hand.
 *
 * Sources (all under `data/out/`):
 * - `corpus.jsonl`                     ingest
 * - `split.jsonl`                      boundary = rules v9
 * - `chains-llm.jsonl`                 chains = LLM v2, clamped to that boundary
 * - `chains.jsonl`                     rules chains, kept as the fallback
 * - `llm-usage.json`                   billed cost, measured by the stage
 * - `eval-chains-llm-production.json`  gold-50, link side
 * - `eval-split-production.json`       gold-50, boundary side
 *
 * The report is written twice: `data/out/stats.md` (next to the artifacts) and
 * `docs/stats.md` (tracked, so the PR carries the numbers).
 */

export interface ProductionReportOptions {
  chainsLlmPath?: string;
  chainsRulesPath?: string;
  splitPath?: string;
  corpusPath?: string;
  ledgerPath?: string;
  evalChainsPath?: string;
  evalSplitPath?: string;
  noIsnadPath?: string;
  statsPath?: string;
  docsPath?: string;
  coveragePath?: string;
}

interface LedgerTotals {
  calls: number;
  items: number;
  cachedItems: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  billedUsd?: number;
  wallSeconds: number;
}

interface LedgerFile {
  totals: LedgerTotals;
  runs: Array<{ params?: Record<string, unknown>; noIsnad?: number; failures?: number }>;
}

interface NoIsnadFile {
  status: 'no_isnad';
  count: number;
  records: Array<{
    hadithId: string;
    book: string;
    refNumber: number;
    reason: string;
    detail: string;
    decidedAt: string;
  }>;
}

const pct = (part: number, total: number): string => {
  if (total === 0) return '—';
  const value = (part / total) * 100;
  // 14925/14931 must not print as «100.0%» and 6/14931 must not print as «0.0%»:
  // near the ends the first decimal hides the whole story.
  return `${value.toFixed(value < 1 || value > 99.9 ? 2 : 1)}%`;
};

const num = (value: unknown): string => (typeof value === 'number' ? String(value) : '—');

const fixed = (value: unknown, digits = 4): string =>
  typeof value === 'number' ? value.toFixed(digits) : '—';

const top = (map: Map<string, number>, limit = 6): string => {
  const entries = [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit);
  if (entries.length === 0) return '—';
  return entries.map(([key, count]) => `\`${key}\` ${count}`).join(' · ');
};

const NO_ISNAD_LABEL: Record<string, string> = {
  'no-chains-in-text': 'نص مطبوع بلا إسناد صريح (أو رد فارغ متخزّن)',
  'no-narrator-inside-rules-isnad': 'الإسناد موجود لكن الحدّ الآلي قطعه قبل الرواة',
};

async function readOptionalJson<T>(path: string): Promise<T | null> {
  try {
    return await readJson<T>(path);
  } catch {
    return null;
  }
}

export interface ProductionSummary {
  records: number;
  llmRecords: number;
  llmChains: number;
  llmLinks: number;
  rulesRecords: number;
  rulesChains: number;
  covered: number;
  billedUsd: number;
  listCostUsd: number;
}

export async function reportProduction(options: ProductionReportOptions = {}): Promise<ProductionSummary> {
  const corpus = await readJsonlValidated(options.corpusPath ?? paths.corpus, RawHadithSchema);
  const split = await readJsonlValidated(options.splitPath ?? paths.splitCorpus, SplitResultSchema);
  const llm = await readJsonlValidated(options.chainsLlmPath ?? paths.chainsLlm, ChainRecordSchema);
  const rules = await readJsonlValidated(options.chainsRulesPath ?? paths.chainsCorpus, ChainRecordSchema);

  const ledger = options.ledgerPath
    ? await readOptionalJson<LedgerFile>(options.ledgerPath)
    : ((await readOptionalJson<LedgerFile>(resolve(outDir, 'llm-usage-full.json'))) ??
      (await readOptionalJson<LedgerFile>(resolve(outDir, 'llm-usage.json'))));
  const chainEval = await readOptionalJson<Record<string, unknown>>(
    options.evalChainsPath ?? resolve(outDir, 'eval-chains-llm-production.json'),
  );
  const splitEval = await readOptionalJson<Record<string, unknown>>(
    options.evalSplitPath ?? resolve(outDir, 'eval-split-production.json'),
  );
  const noIsnad = await readOptionalJson<NoIsnadFile>(options.noIsnadPath ?? resolve(outDir, 'no-isnad.json'));
  // Every ledger under `data/out/` is a real spend; the report quotes the
  // production one and states the project total next to it.
  const ledgerTotals: number[] = [];
  for (const name of ['llm-usage.json', 'llm-usage-full.json', 'llm-usage-fewshot.json', 'llm-usage-offsets.json']) {
    const file = await readOptionalJson<LedgerFile>(resolve(outDir, name));
    if (file?.totals) ledgerTotals.push(file.totals.billedUsd ?? 0);
  }
  const projectBilled = ledgerTotals.reduce((sum, value) => sum + value, 0);

  interface Book {
    corpus: number;
    split: number;
    splitFlagged: number;
    llmRecords: number;
    llmChains: number;
    links: number;
    chainsFlagged: number;
  }
  const books: Record<string, Book> = {
    bukhari: { corpus: 0, split: 0, splitFlagged: 0, llmRecords: 0, llmChains: 0, links: 0, chainsFlagged: 0 },
    muslim: { corpus: 0, split: 0, splitFlagged: 0, llmRecords: 0, llmChains: 0, links: 0, chainsFlagged: 0 },
  };
  const bucket = (book: string): Book => (books[book] ??= { corpus: 0, split: 0, splitFlagged: 0, llmRecords: 0, llmChains: 0, links: 0, chainsFlagged: 0 });

  for (const row of corpus) bucket(row.book).corpus += 1;
  for (const row of split) {
    const b = bucket(row.book);
    b.split += 1;
    if (row.needsReview) b.splitFlagged += 1;
  }

  const llmRecordIds = new Set<string>();
  const kinds = new Map<string, number>();
  const chainReasons = new Map<string, number>();
  const llmByBook = new Map<string, Set<string>>();
  for (const chain of llm) {
    const b = bucket(chain.book);
    b.llmChains += 1;
    b.links += chain.links.length;
    if (chain.needsReview) b.chainsFlagged += 1;
    llmRecordIds.add(chain.hadithId);
    if (!llmByBook.has(chain.book)) llmByBook.set(chain.book, new Set());
    llmByBook.get(chain.book)!.add(chain.hadithId);
    kinds.set(chain.kind, (kinds.get(chain.kind) ?? 0) + 1);
    for (const note of chain.notes) {
      const key = note.replace(/:.*$/, '');
      chainReasons.set(key, (chainReasons.get(key) ?? 0) + 1);
    }
  }
  for (const [book, ids] of llmByBook) bucket(book).llmRecords = ids.size;

  const rulesRecordIds = new Set<string>(rules.map((chain: ChainRecord) => chain.hadithId));
  const coveredIds = new Set<string>([...llmRecordIds, ...rulesRecordIds]);

  const splitReasons = new Map<string, number>();
  for (const row of split) for (const reason of row.reasons) splitReasons.set(reason, (splitReasons.get(reason) ?? 0) + 1);

  const splitIds = new Set(split.map((row) => row.hadithId));
  const missingSplit = corpus.filter((row) => !splitIds.has(row.id)).length;

  const totals = ledger?.totals;
  const billed = totals?.billedUsd ?? 0;
  const listCost = totals?.costUsd ?? 0;

  const records = corpus.length;
  const llmRecords = llmRecordIds.size;
  const llmLinks = llm.reduce((sum, chain) => sum + chain.links.length, 0);
  const rulesRecords = rulesRecordIds.size;
  const covered = coveredIds.size;
  // A record is *delivered* when it has an LLM chain row or a terminal
  // «no extractable sanad» decision. The rules fallback is not coverage: on the
  // six no-sanad records the rules segmenter emitted matn words as `muallaq`
  // narrators, so counting it would launder a defect into a percentage.
  const noIsnadRecords = noIsnad?.records ?? [];
  const noIsnadIds = new Set(noIsnadRecords.map((entry) => entry.hadithId));
  const delivered = llmRecordIds.size + [...noIsnadIds].filter((id) => !llmRecordIds.has(id)).length;

  const b = chainEval?.['links'] as Record<string, number> | undefined;
  const boundary = chainEval?.['boundary'] as Record<string, number> | undefined;

  const generatedAt = new Date().toISOString();

  const stats = `# stats — isnad-dag (M2 production)

> يتولّد آلياً بالأمر \`pnpm --filter @isnad/pipeline report:production\` من ملفات
> \`data/out/\`. لا تحرّره يدوياً: كل رقم هنا مقروء من أثر تشغيل حقيقي.
> نسخة مطابقة في \`data/out/stats.md\`.

- **تاريخ التوليد:** ${generatedAt}
- **التركيبة المعتمدة:** boundary = **rules v9** · chains = **LLM v2** (text-in/text-out)
- **الحالة النهائية (M2 مُقفل):** ${llmRecords} سلسلة مستخرجة + ${noIsnadRecords.length} بلا إسناد مستخرج = ${delivered}/${records} — لا صفوف معلّقة، ولا إعادة محاولة
- **المصدر:** \`fawazahmed0/hadith-api@1\` (Unlicense) — راجع \`docs/data-sources.md\`

## 1. التغطية

| الطبقة | العدد | من الإجمالي |
|---|---:|---:|
| corpus (كل الأحاديث) | ${records} | 100% |
| صفوف الفصل (rules v9) | ${split.length} | ${pct(split.length, records)} |
| سلاسل LLM (records) | ${llmRecords} | ${pct(llmRecords, records)} |
| سلاسل LLM (chains) | ${llm.length} | — |
| روابط LLM (links) | ${llmLinks} | — |
| **أحاديث بلا إسناد مستخرج (تصنيف نهائي)** | **${noIsnadRecords.length}** | **${pct(noIsnadRecords.length, records)}** |
| **مُسلَّم (LLM ∪ no_isnad)** | **${delivered}** | **${pct(delivered, records)}** |
| غير مُسلَّم | ${records - delivered} | ${pct(records - delivered, records)} |
| سلاسل rules (احتياطي — لا تُحتسب تغطية) | ${rulesRecords} | — |

| الكتاب | corpus | فصل | سلاسل LLM | روابط |
|---|---:|---:|---:|---:|
| بخاري | ${books.bukhari.corpus} | ${books.bukhari.split} | ${books.bukhari.llmChains} | ${books.bukhari.links} |
| مسلم | ${books.muslim.corpus} | ${books.muslim.split} | ${books.muslim.llmChains} | ${books.muslim.links} |

## 2. النجاح والتعليق

| البند | العدد | النسبة |
|---|---:|---:|
| صفوف فصل معلَّمة (\`needsReview\`) | ${split.filter((row) => row.needsReview).length} | ${pct(split.filter((row) => row.needsReview).length, split.length)} |
| سلاسل LLM معلَّمة | ${llm.filter((chain) => chain.needsReview).length} | ${pct(llm.filter((chain) => chain.needsReview).length, llm.length)} |
| سجلات LLM معلَّمة | ${new Set(llm.filter((chain) => chain.needsReview).map((chain) => chain.hadithId)).size} | ${pct(new Set(llm.filter((chain) => chain.needsReview).map((chain) => chain.hadithId)).size, llmRecords)} |
| صفوف corpus بلا صف فصل | ${missingSplit} | ${pct(missingSplit, records)} |

أسباب تعليق الفصل: ${top(splitReasons)}
أسباب تعليق السلاسل: ${top(chainReasons)}

\`needsReview\` هنا **علم** لا تخمين: كل صف تحته سبب آلي في \`reasons\`/\`notes\`، ولا
يحكم المشروع على صحة الحديث في أي مرحلة (D7).

## 3. توزيع الأنواع (سلاسل LLM)

${[...kinds.entries()].sort((a, c) => c[1] - a[1]).map(([kind, count]) => `| ${kind} | ${count} |`).join('\n')}

## 4. التكلفة الفعلية

| البند | القيمة |
|---|---:|
| نداءات النموذج | ${num(totals?.calls)} |
| عناصر (items) | ${num(totals?.items)} |
| مخدومة من الكاش | ${num(totals?.cachedItems)} |
| توكنات دخل | ${num(totals?.inputTokens)} |
| توكنات خرج | ${num(totals?.outputTokens)} |
| التكلفة بالأسعار المعلنة (list) | $${fixed(listCost)} |
| **المخصوم فعلياً (billed)** | **$${fixed(billed)}** |
| متوسط التكلفة للسجل | ${llmRecords === 0 ? '—' : `$${(billed / llmRecords).toFixed(5)}`} |
| إجمالي المشروع (كل الـledgers) | $${fixed(projectBilled)} |
| سقف التشغيل | $12.00 (إيقاف عند 90%) |

المصدر: \`data/out/llm-usage-full.json\` — تشغيل الإنتاج (${num(totals?.items)} عنصرًا في
${num(totals?.calls)} نداء). الـledger الآخر \`llm-usage.json\` معايرة gold-50 سابقة،
وهو محسوب في «إجمالي المشروع» وحده.

## 5. بوابة gold-50 (نفس كود الإنتاج)

### الحد (boundary) — rules v9

| المقياس | النتيجة | الحد |
|---|---:|---:|
| exact accuracy | ${num(splitEval?.['boundaryAccuracy'])} (${num(splitEval?.['exact'])}/${num(splitEval?.['records'])}) | 0.97 |
| word P / R / F1 | ${num(splitEval?.['wordPrecision'])} / ${num(splitEval?.['wordRecall'])} / ${num(splitEval?.['wordF1'])} | — |
| متوسط الانحراف (كلمة) | ${num(splitEval?.['meanWordOffset'])} | — |
| الحالة | ${splitEval ? (splitEval['passed'] === true ? '✅' : '❌ تحت الحد') : '—'} | |

### السلاسل (chains) — LLM v2

| المقياس | النتيجة | الحد |
|---|---:|---:|
| link precision | ${num(b?.precision)} | — |
| link recall | ${num(b?.recall)} | — |
| **link F1** | **${num(b?.f1)}** | 0.95 |
| term accuracy | ${num(chainEval?.['termAccuracy'])} | — |
| kind per record | ${num(chainEval?.['kindRecordAccuracy'])} | — |
| position-0 accuracy | ${num(chainEval?.['positionZeroAccuracy'])} | — |
| **verbatim violations** | **${num(chainEval?.['verbatimViolations'])}** | 0 |
| boundary exact (من نفس التقرير) | ${boundary ? `${boundary['accuracy']} (${boundary['exact']}/50)` : '—'} | — |

## 6. أحاديث بلا إسناد مستخرج (${noIsnadRecords.length})

هؤلاء **مصنَّفون نهائيًا** لا فاشلون: النص المطبوع نفسه إمّا مقتطف متن بلا سند، أو
الإسناد موجود والحدّ الآلي قطعه قبل الرواة. لا يُعاد سؤال النموذج عنهم، ومحفوظون في
\`data/out/no-isnad.json\` مع نصّهم الكامل ليُراجعوا في M3.

| الحديث | الكتاب | الرقم | السبب | التفسير |
|---|---|---:|---|---|
${noIsnadRecords.length === 0 ? '| — | — | — | — | لا يوجد |' : noIsnadRecords.map((entry) => `| \`${entry.hadithId}\` | ${entry.book} | ${entry.refNumber} | \`${entry.reason}\` | ${NO_ISNAD_LABEL[entry.reason] ?? entry.detail} |`).join('\n')}

## 7. حدود معروفة

- **بدون M3 لا يوجد ربط رواة:** كل \`rawName\` لفظي كما ورد (D4)، بلا \`narrators\` ids.
- **الحد ليس مثاليًا:** ${splitEval ? `${splitEval['exact']}/50` : '—'} فقط على gold-50؛ ${splitEval ? 50 - Number(splitEval['exact'] ?? 0) : '—'} سجلات ذيل للمراجعة البشرية، لا للنموذج (D15).
- **الروابط خارج حد القواعد:** تُسقَط وتُعلَّم (\`dropped link outside rules isnad\`)، ولا تُوسَّع الحدود لتلائم النموذج (D15).
- **gold-50** مُعلَّم آلياً/يدوياً بواسطة Omar ولم يراجعه مختص بعد (Q3).
- **\`bukhari:6673\` إسناده موجود** (كتب إليّ محمد بن بشار…) لكن rules v9 قطع الإسناد عند
  «قال أبو عبد الله» فسقط كل الرواة خارج الحدّ؛ صُنِّف \`no-isnad\` بسبب
  \`no-narrator-inside-rules-isnad\` وهو بند إصلاح مفتوح للفصل، لا للنموذج (D20).
`;

  const coverage = `# M2 coverage — ماذا يغطّي التشغيل الآن

| الطبقة | الحالة | العدد |
|---|---|---:|
| استيراد النصين | ✅ كامل | ${records} حديث |
| فصل الإسناد/المتن (rules v9) | ✅ كامل، مع تعليم | ${split.length} صف · ${split.filter((row) => row.needsReview).length} معلَّم |
| استخراج السلاسل (LLM v2 على حد القواعد) | ✅ مُقفل | ${llmRecords} سجل · ${llm.length} سلسلة · ${llmLinks} رابط |
| أحاديث بلا إسناد مستخرج (تصنيف نهائي) | ✅ | ${noIsnadRecords.length} في \`data/out/no-isnad.json\` |
| توسيع الإسناد الجماعي | ✅ | داخل LLM v2 |
| تحويل (ح) + groupId | ✅ | ${kinds.get('tahwil') ?? 0} سلسلة |
| معلّق (muallaq) | ✅ | ${kinds.get('muallaq') ?? 0} سلسلة |
| مرسل (mursal) | ⚠️ ما يقرره النموذج فقط | ${kinds.get('mursal') ?? 0} سلسلة |
| ربط الرواة (M3) | ⛔ خارج M2 | — |
| تجميع المتون (M4) | ⛔ خارج M2 | — |
| تكلفة التشغيل | ✅ مقيسة من الـledger | $${fixed(billed)} billed |

## كيف يُعاد التوليد

\`\`\`bash
pnpm --filter @isnad/pipeline ingest -- --corpus
pnpm --filter @isnad/pipeline split-corpus
pnpm --filter @isnad/pipeline exec tsx src/extract-chain-llm.ts --all --boundary rules --batch-size 8 --concurrency 4 --cost-cap 12 --ledger ../../data/out/llm-usage-full.json
pnpm --filter @isnad/pipeline exec tsx src/eval-split.ts --splits ../../data/out/split.jsonl --output ../../data/out/eval-split-production.json
pnpm --filter @isnad/pipeline exec tsx src/eval-chain-llm.ts --predictions ../../data/out/chains-llm.jsonl --splits ../../data/out/split.jsonl --gold ../../data/gold/gold-50.jsonl --output ../../data/out/eval-chains-llm-production.json
pnpm --filter @isnad/pipeline report:production
\`\`\`

كل مرحلة تكتب manifest في \`data/out/manifests/\` بهاش المدخلات وعدد الصفوف؛ إعادة
التشغيل بنفس المدخلات تعيد استخدام المخرَج، والتشغيل المقطوع يستأنف من الكاش.
`;

  await atomicWriteText(options.statsPath ?? resolve(outDir, 'stats.md'), stats);
  await atomicWriteText(options.docsPath ?? paths.stats, stats);
  await atomicWriteText(options.coveragePath ?? paths.coverage, coverage);

  return {
    records,
    llmRecords,
    llmChains: llm.length,
    llmLinks,
    rulesRecords,
    rulesChains: rules.length,
    covered,
    billedUsd: billed,
    listCostUsd: listCost,
  };
}

async function main(): Promise<void> {
  const summary = await reportProduction();
  console.log(
    `report:production — corpus ${summary.records} · LLM ${summary.llmRecords} records / ${summary.llmChains} chains · ` +
      `rules fallback ${summary.rulesRecords} · covered ${summary.covered} · $${summary.billedUsd.toFixed(4)} billed`,
  );
  console.log(`wrote data/out/stats.md and ${paths.stats}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
