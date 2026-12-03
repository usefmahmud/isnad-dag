import { type MatnSummary, SITE_NAME } from '@isnad/shared';
import Link from 'next/link';

import { getSlice } from '../lib/dataset';

export const dynamic = 'force-dynamic';

function MatnRow({ matn }: { matn: MatnSummary }) {
  return (
    <li className="rounded-2xl border border-border bg-surface p-5 transition hover:border-amber-600/50">
      <Link href={`/matn/${matn.clusterId}`} className="block space-y-2">
        <div className="flex items-start justify-between gap-4">
          <h2 className="text-lg font-semibold leading-snug">{matn.title}</h2>
          <span className="shrink-0 rounded-full border border-border px-2 py-0.5 text-[11px] text-muted">
            {matn.pathsCount} طريق
          </span>
        </div>
        <p className="line-clamp-2 text-sm leading-relaxed text-muted">{matn.preview}</p>
        <p className="text-[12px] text-muted">
          البخاري: {matn.hadithNumbers.join('، ')} — مجموعة #{matn.clusterId}
        </p>
      </Link>
    </li>
  );
}

export default function HomePage() {
  const { matns } = getSlice();

  return (
    <main className="mx-auto max-w-4xl space-y-8 px-5 py-10">
      <header className="space-y-3">
        <p className="text-sm text-muted">المرحلة 1 — شريحة رأسية</p>
        <h1 className="text-3xl font-semibold tracking-tight">{SITE_NAME}</h1>
        <p className="max-w-2xl text-base leading-relaxed text-muted">
          عشرون حديثًا من صحيح البخاري، كل واحد منها معروض كخريطة طرق: من النبي ﷺ إلى شيخ
          البخاري، والراوي المشترك عقدة واحدة. الأداة تعرض الطرق فقط ولا تحكم على الحديث.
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
        <ul className="space-y-3">
          {matns.map((matn) => (
            <MatnRow key={matn.clusterId} matn={matn} />
          ))}
        </ul>
      )}
    </main>
  );
}
