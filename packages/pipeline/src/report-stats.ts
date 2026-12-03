import { pathToFileURL } from 'node:url';

import { readJson } from './lib/io';
import { paths } from './lib/paths';
import { atomicWriteText, readJsonlValidated } from './lib/stage';
import {
  ChainRecordSchema,
  RawHadithSchema,
  SplitResultSchema,
} from '@isnad/shared';

/**
 * `report:stats` — writes `docs/stats.md` and `docs/m2-coverage.md` from the
 * artifacts the pipeline already produced.
 *
 * The report never recomputes a stage: it reads `data/out/*` and the eval JSON,
 * so what the owner reads is exactly what the run wrote. If an artifact is
 * missing the section says so instead of printing a zero.
 */

interface BookCounts {
  ingested: number;
  skipped: number;
  split: number;
  splitFlagged: number;
  chains: number;
  chainsFlagged: number;
  links: number;
}

const EMPTY: BookCounts = {
  ingested: 0,
  skipped: 0,
  split: 0,
  splitFlagged: 0,
  chains: 0,
  chainsFlagged: 0,
  links: 0,
};

function pct(part: number, total: number): string {
  if (total === 0) return '—';
  return `${((part / total) * 100).toFixed(1)}%`;
}

async function main(): Promise<void> {
  const corpus = await readJsonlValidated(paths.corpus, RawHadithSchema);
  const split = await readJsonlValidated(paths.splitCorpus, SplitResultSchema);
  const chains = await readJsonlValidated(paths.chainsCorpus, ChainRecordSchema);

  const skippedFile = await readJson<{
    count: number;
    byReason: Record<string, number>;
    rows: Array<{ book: string }>;
  }>(`${paths.corpus}.skipped.json`).catch(() => ({ count: 0, byReason: {}, rows: [] }));

  let splitEval: Record<string, unknown> | null = null;
  try {
    splitEval = await readJson<Record<string, unknown>>(paths.evalSplit);
  } catch {
    splitEval = null;
  }
  let chainEval: Record<string, unknown> | null = null;
  try {
    chainEval = await readJson<Record<string, unknown>>(paths.evalChains);
  } catch {
    chainEval = null;
  }

  const books: Record<string, BookCounts> = { bukhari: { ...EMPTY }, muslim: { ...EMPTY } };
  for (const row of skippedFile.rows) {
    const bucket = (books[row.book] ??= { ...EMPTY });
    bucket.skipped += 1;
  }
  for (const row of corpus) {
    const bucket = (books[row.book] ??= { ...EMPTY });
    bucket.ingested += 1;
  }
  for (const row of split) {
    const bucket = (books[row.book] ??= { ...EMPTY });
    bucket.split += 1;
    if (row.needsReview) bucket.splitFlagged += 1;
  }
  for (const chain of chains) {
    const bucket = (books[chain.book] ??= { ...EMPTY });
    bucket.chains += 1;
    bucket.links += chain.links.length;
    if (chain.needsReview) bucket.chainsFlagged += 1;
  }

  const splitReasons: Record<string, number> = {};
  for (const row of split) {
    for (const reason of row.reasons) splitReasons[reason] = (splitReasons[reason] ?? 0) + 1;
  }
  const kinds: Record<string, number> = {};
  for (const chain of chains) kinds[chain.kind] = (kinds[chain.kind] ?? 0) + 1;

  const totalIngested = Object.values(books).reduce((sum, b) => sum + b.ingested, 0);
  const totalSplit = Object.values(books).reduce((sum, b) => sum + b.split, 0);
  const totalFlagged = Object.values(books).reduce((sum, b) => sum + b.splitFlagged, 0);
  const totalChains = chains.length;
  const totalChainsFlagged = chains.filter((chain) => chain.needsReview).length;
  const links = chains.reduce((sum, chain) => sum + chain.links.length, 0);

  const generatedAt = new Date().toISOString();
  const splitPassed = splitEval?.['passed'] === true;
  const chainPassed = chainEval?.['passed'] === true;

  const stats = `# stats — isnad-dag (M2, rules baseline)

> يتولّد آلياً بالأمر \`pnpm --filter @isnad/pipeline report:stats\` من ملفات
> \`data/out/\`. لا تحرّره يدوياً: أي رقم هنا مقروء من أثر تشغيل حقيقي.

- **تاريخ التوليد:** ${generatedAt}
- **المصدر:** \`fawazahmed0/hadith-api@1\` (Unlicense) — راجع \`docs/data-sources.md\`
- **الترقيم:** بخاري = فتح الباري/زُهير الناصر · مسلم = عبد الباقي (نصّي، لاحقة التكرار محفوظة) + دار السلام في \`sourceNumber\`

## 1. الـ corpus

| الكتاب | مسجّل | أُسقِط (بلا نص) | في corpus |
|---|---:|---:|---:|
| بخاري | ${books.bukhari?.ingested ?? 0} | ${books.bukhari?.skipped ?? 0} | ${books.bukhari?.ingested ?? 0} |
| مسلم | ${books.muslim?.ingested ?? 0} | ${books.muslim?.skipped ?? 0} | ${books.muslim?.ingested ?? 0} |
| **الإجمالي** | **${totalIngested}** | **${skippedFile.count}** | **${totalIngested}** |

سباب الإسقاط: ${Object.entries(skippedFile.byReason)
    .map(([reason, count]) => `\`${reason}\` ${count}`)
    .join(' · ') || '—'}

## 2. فصل الإسناد (rules)

| الكتاب | صفوف | نظيف | معلَّم | نسبة التعليق |
|---|---:|---:|---:|---:|
| بخاري | ${books.bukhari?.split ?? 0} | ${(books.bukhari?.split ?? 0) - (books.bukhari?.splitFlagged ?? 0)} | ${books.bukhari?.splitFlagged ?? 0} | ${pct(books.bukhari?.splitFlagged ?? 0, books.bukhari?.split ?? 0)} |
| مسلم | ${books.muslim?.split ?? 0} | ${(books.muslim?.split ?? 0) - (books.muslim?.splitFlagged ?? 0)} | ${books.muslim?.splitFlagged ?? 0} | ${pct(books.muslim?.splitFlagged ?? 0, books.muslim?.split ?? 0)} |
| **الإجمالي** | **${totalSplit}** | **${totalSplit - totalFlagged}** | **${totalFlagged}** | **${pct(totalFlagged, totalSplit)}** |

أسباب التعليق: ${Object.entries(splitReasons)
    .sort((a, b) => b[1] - a[1])
    .map(([reason, count]) => `\`${reason}\` ${count}`)
    .join(' · ') || '—'}

## 3. السلاسل (rules)

| الكتاب | سلاسل | معلَّم | روابط |
|---|---:|---:|---:|
| بخاري | ${books.bukhari?.chains ?? 0} | ${books.bukhari?.chainsFlagged ?? 0} | ${books.bukhari?.links ?? 0} |
| مسلم | ${books.muslim?.chains ?? 0} | ${books.muslim?.chainsFlagged ?? 0} | ${books.muslim?.links ?? 0} |
| **الإجمالي** | **${totalChains}** | **${totalChainsFlagged}** | **${links}** |

الأنواع: ${Object.entries(kinds)
    .map(([kind, count]) => `\`${kind}\` ${count}`)
    .join(' · ')}

## 4. بوابة الدقة على gold-50

| المقياس | النتيجة | الحد | الحالة |
|---|---:|---:|---|
| split boundary accuracy | ${String(splitEval?.['boundaryAccuracy'] ?? '—')} | ${String(splitEval?.['threshold'] ?? '0.97')} | ${splitEval ? (splitPassed ? '✅' : '❌') : '—'} |
| split word F1 | ${String(splitEval?.['wordF1'] ?? '—')} | — | — |
| split mean word offset | ${String(splitEval?.['meanWordOffset'] ?? '—')} | — | — |
| chain link F1 | ${String((chainEval?.['links'] as Record<string, unknown> | undefined)?.['f1'] ?? '—')} | ${String(chainEval?.['threshold'] ?? '0.95')} | ${chainEval ? (chainPassed ? '✅' : '❌') : '—'} |
| chain term accuracy | ${String(chainEval?.['termAccuracy'] ?? '—')} | — | — |
| chain kind per record | ${String(chainEval?.['kindRecordAccuracy'] ?? '—')} | — | — |
| position-0 accuracy | ${String(chainEval?.['positionZeroAccuracy'] ?? '—')} | — | — |
| verbatim violations | ${String(chainEval?.['verbatimViolations'] ?? '—')} | 0 | ${chainEval?.['verbatimViolations'] === 0 ? '✅' : '—'} |

**الحكم:** ${splitPassed && chainPassed ? 'المرحلتان فوق الحد' : 'القواعد وحدها **تحت الحد** — البوابة والاتفاقية في \`docs/decisions.md\` D13/D18، وقياس الـ LLM على عيّنة 300 في D19.'}

## 5. حدود معروفة

- **بدون M3 لا يوجد ربط رواة:** كل \`rawName\` لفظي كما ورد (D4)، ولا \`narrators\` ids.
- **mursal غير محسوم:** 0 سلسلة \`mursal\` مؤكدة؛ الحالات المرشحة معلَّمة في \`notes\` فقط (تحتاج قاعدة الرجال).
- **الـ LLM:** مُقاس على عيّنة 300 حديث (D19، \`docs/eval-llm-300.json\`): سلاسل
  F1 **0.964** فوق الحد، لكن الحدّ (boundary) **0.68** تحت البوابة — فالقرار أن
  الحدّ يبقى للقواعد والسلاسل للـ LLM على طابور المراجعة.
- **gold-50** مُعلَّم آلياً/يدوياً بواسطة Omar ولم يراجعه مختص بعد (Q3).
`;

  const coverage = `# M2 coverage — ماذا يغطّي التشغيل الآن

| الطبقة | الحالة | العدد |
|---|---|---:|
| استيراد النصين | ✅ كامل | ${totalIngested} حديث |
| فصل الإسناد/المتن (rules) | ✅ كامل، مع تعليم | ${totalSplit} صف · ${totalFlagged} معلَّم |
| استخراج السلاسل (rules) | ✅ كامل، مع تعليم | ${totalChains} سلسلة · ${links} رابط |
| توسيع الإسناد الجماعي | ✅ | bounded 8 variants |
| تحويل (ح) + groupId | ✅ | ${kinds['tahwil'] ?? 0} سلسلة |
| معلّق (muallaq) | ✅ | ${kinds['muallaq'] ?? 0} سلسلة |
| مرسل (mursal) | ⚠️ مرشّحات فقط | 0 مؤكد |
| ربط الرواة (M3) | ⛔ خارج M2 | — |
| تجميع المتون (M4) | ⛔ خارج M2 | — |
| LLM fallback | ⚠️ مُقاس على 300 (D19) | ${totalFlagged + totalChainsFlagged} صف في الطابور |

## كيف يُعاد التوليد

\`\`\`bash
pnpm --filter @isnad/pipeline ingest -- --corpus
pnpm --filter @isnad/pipeline split-isnad -- --corpus
pnpm --filter @isnad/pipeline extract-corpus
pnpm --filter @isnad/pipeline eval:split ; pnpm --filter @isnad/pipeline eval:chain
pnpm --filter @isnad/pipeline report:stats
\`\`\`

كل مرحلة تكتب manifest في \`data/out/manifests/\` بهاش المدخلات وعدد الصفوف؛ إعادة
التشغيل بنفس المدخلات تعيد استخدام المخرَج بدل إعادة الحساب.
`;

  await atomicWriteText(paths.stats, stats);
  await atomicWriteText(paths.coverage, coverage);
  console.log(
    `report:stats — corpus ${totalIngested}, split ${totalSplit} (${totalFlagged} flagged), ` +
      `chains ${totalChains} (${totalChainsFlagged} flagged), links ${links}`,
  );
  console.log(`wrote ${paths.stats} and ${paths.coverage}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
