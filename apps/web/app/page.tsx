import { SITE_NAME } from '@isnad/shared';
import { Suspense } from 'react';

import { MatnBrowser } from '../components/matn-browser';
import { getSlice, queryIndex, type BookKey, type SortKey } from '../lib/dataset';

export const dynamic = 'force-dynamic';

const SORTS: SortKey[] = ['cluster', 'paths_desc', 'paths_asc', 'title', 'number'];
const PAGE_SIZE = 40;

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

function first(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? '';
  return value ?? '';
}

export default async function HomePage({ searchParams }: PageProps) {
  const params = await searchParams;
  const q = first(params.q).slice(0, 120);
  const bookParam = first(params.book);
  const book: BookKey | 'all' = bookParam === 'bukhari' || bookParam === 'muslim' ? bookParam : 'all';
  const sortParam = first(params.sort) as SortKey;
  const sort: SortKey = SORTS.includes(sortParam) ? sortParam : 'cluster';
  const page = Math.max(1, Math.min(400, Number.parseInt(first(params.page), 10) || 1));

  const slice = getSlice();
  const result = queryIndex({ q, book, sort, page, perPage: PAGE_SIZE * page });

  return (
    <main className="mx-auto max-w-4xl space-y-8 px-5 py-10">
      <header className="space-y-3">
        <p className="text-sm text-muted">فهرس المتون</p>
        <h1 className="text-3xl font-semibold tracking-tight">{SITE_NAME}</h1>
        <p className="max-w-2xl text-base leading-relaxed text-muted">
          متون صحيحَي البخاري ومسلم، كل واحد منها معروض كخريطة طرق: من النبي ﷺ إلى شيخ المصنّف،
          والراوي المشترك عقدة واحدة. اضغط أي راوٍ في الخريطة لإبراز مساره كاملًا. ابحث في المتون أو
          رتّبها بحسب عدد الطرق أو رقم الحديث. الأداة تعرض الطرق فقط ولا تحكم على الحديث.
        </p>
      </header>

      {slice.matns.length === 0 ? (
        <section className="rounded-2xl border border-dashed border-border bg-surface p-6 text-sm leading-relaxed text-muted">
          لا توجد بيانات بعد. شغّل الـ pipeline أولًا:
          <code dir="ltr" className="mx-2 rounded bg-black/5 px-2 py-1 text-xs dark:bg-white/10">
            pnpm --filter @isnad/pipeline all
          </code>
        </section>
      ) : (
        <Suspense fallback={<p className="text-sm text-muted">جارٍ تحميل الفهرس…</p>}>
          <MatnBrowser
            items={result.items}
            total={result.total}
            query={{ q, book, sort, page }}
            corpusSize={slice.matns.length}
          />
        </Suspense>
      )}
    </main>
  );
}
