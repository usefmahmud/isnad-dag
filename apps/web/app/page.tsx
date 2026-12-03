import { SITE_NAME } from '@isnad/shared';

import { MatnBrowser } from '../components/matn-browser';
import { getSlice } from '../lib/dataset';

export const dynamic = 'force-dynamic';

export default function HomePage() {
  const { matns } = getSlice();

  return (
    <main className="mx-auto max-w-4xl space-y-8 px-5 py-10">
      <header className="space-y-3">
        <p className="text-sm text-muted">فهرس المتون</p>
        <h1 className="text-3xl font-semibold tracking-tight">{SITE_NAME}</h1>
        <p className="max-w-2xl text-base leading-relaxed text-muted">
          متون صحيحَي البخاري ومسلم، كل واحد منها معروض كخريطة طرق: من النبي ﷺ إلى شيخ المصنّف،
          والراوي المشترك عقدة واحدة. ابحث في المتون أو رتّبها بحسب عدد الطرق أو رقم الحديث. الأداة
          تعرض الطرق فقط ولا تحكم على الحديث.
        </p>
      </header>

      {matns.length === 0 ? (
        <section className="rounded-2xl border border-dashed border-border bg-surface p-6 text-sm leading-relaxed text-muted">
          لا توجد بيانات بعد. شغّل الـ pipeline أولًا:
          <code dir="ltr" className="mx-2 rounded bg-black/5 px-2 py-1 text-xs dark:bg-white/10">
            pnpm --filter @isnad/pipeline all
          </code>
        </section>
      ) : (
        <MatnBrowser matns={matns} />
      )}
    </main>
  );
}
