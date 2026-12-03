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

const pct = (part: number, total: number): string =>
  total === 0 ? '—' : `${((part / total) * 100).toFixed(1)}%`;

const num = (value: unknown): string => (typeof value === 'number' ? String(value) : '—');

const fixed = (value: unknown, digits = 4): string =>
  typeof value === 'number' ? value.toFixed(digits) : '—';

const top = (map: Map<string, number>, limit = 6): string => {
  const entries = [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit);
  if (entries.length === 0) return '—';
  return entries.map(([key, count]) => `\`${key}\` ${count}`).join(' · ');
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

  const ledger = await readOptionalJson<{ totals: LedgerTotals; runs: Array<{ params?: Record<string, unknown> }> }>(
    options.ledgerPath ?? resolve(outDir, 'llm-usage.json'),
  );
  const chainEval = await readOptionalJson<Record<string, unknown>>(
    options.evalChainsPath ?? resolve(outDir, 'eval-chains-llm-production.json'),
  );
  const splitEval = await readOptionalJson<Record<string, unknown>>(
    options.evalSplitPath ?? resolve(outDir, 'eval-split-production.json'),
  );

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

  const b = chainEval?.['links'] as Record<string, number> | undefined;
  const boundary = chainEval?.['boundary'] as Record<string, number> | undefined;

  const generatedAt = new Date().toISOString();

  const stats = `# stats — isnad-dag (M2 production)

> يتولّد آلياً بالأمر \`pnpm --filter @isnad/pipeline report:production\` من ملفات
> \`data/out/\`. لا تحرّره يدوياً: كل رقم هنا مقروء من أثر تشغيل حقيقي.
> نسخة مطابقة في \`data/out/stats.md\`.

- **تاريخ التوليد:** ${generatedAt}
- **التركيبة المعتمدة:** boundary = **rules v9** · chains = **LLM v2** (text-in/text-out)
- **المصدر:** \`fawazahmed0/hadith-api@1\` (Unlicense) — راجع \`docs/data-sources.md\`

## 1. التغطية

| الطبقة | العدد | من الإجمالي |
|---|---:|---:|
| corpus (كل الأحاديث) | ${records} | 100% |
| صفوف الفصل (rules v9) | ${split.length} | ${pct(split.length, records)} |
| سلاسل LLM (records) | ${llmRecords} | ${pct(llmRecords, records)} |
| سلاسل LLM (chains) | ${llm.length} | — |
| روابط LLM (links) | ${llmLinks} | — |
| سلاسل rules (احتياطي) | ${rulesRecords} | ${pct(rulesRecords, records)} |
| **مغطّى بأي سلسلة (LLM ∪ rules)** | **${covered}** | **${pct(covered, records)}** |
| بلا أي سلسلة | ${records - covered} | ${pct(records - covered, records)} |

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
| سقف التشغيل | $12.00 (إيقاف عند 90%) |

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

## 6. حدود معروفة

- **بدون M3 لا يوجد ربط رواة:** كل \`rawName\` لفظي كما ورد (D4)، بلا \`narrators\` ids.
- **الحد ليس مثاليًا:** ${splitEval ? `${splitEval['exact']}/50` : '—'} فقط على gold-50؛ ${splitEval ? 50 - Number(splitEval['exact'] ?? 0) : '—'} سجلات ذيل للمراجعة البشرية، لا للنموذج (D15).
- **الروابط خارج حد القواعد:** تُسقَط وتُعلَّم (\`dropped link outside rules isnad\`)، ولا تُوسَّع الحدود لتلائم النموذج (D15).
- **gold-50** مُعلَّم آلياً/يدوياً بواسطة Omar ولم يراجعه مختص بعد (Q3).
`;

  const coverage = `# M2 coverage — ماذا يغطّي التشغيل الآن

| الطبقة | الحالة | العدد |
|---|---|---:|
| استيراد النصين | ✅ كامل | ${records} حديث |
| فصل الإسناد/المتن (rules v9) | ✅ كامل، مع تعليم | ${split.length} صف · ${split.filter((row) => row.needsReview).length} معلَّم |
| استخراج السلاسل (LLM v2 على حد القواعد) | ${pct(llmRecords, records)} | ${llm.length} سلسلة · ${llmLinks} رابط |
| سجلات بلا سلسلة LLM (احتياطي rules) | — | ${records - llmRecords} |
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
pnpm --filter @isnad/pipeline exec tsx src/extract-chain-llm.ts --all --boundary rules \\
  --batch-size 8 --concurrency 4 --cost-cap 12
pnpm --filter @isnad/pipeline exec tsx src/eval-split.ts --splits ../../data/out/split.jsonl \\
  --output ../../data/out/eval-split-production.json
pnpm --filter @isnad/pipeline exec tsx src/eval-chain-llm.ts --predictions ../../data/out/chains-llm.jsonl \\
  --splits ../../data/out/split.jsonl --gold ../../data/gold/gold-50.jsonl \\
  --output ../../data/out/eval-chains-llm-production.json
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
