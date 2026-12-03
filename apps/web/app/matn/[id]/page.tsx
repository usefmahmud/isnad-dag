import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { IsnadGraph } from '../../../components/graph-loader';
import { getSlice } from '../../../lib/dataset';

export const dynamic = 'force-dynamic';

interface PageProps {
  params: Promise<{ id: string }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { id } = await params;
  const matn = getSlice().matns.find((candidate) => candidate.clusterId === Number(id));
  return { title: matn ? `${matn.title} — خريطة الأسانيد` : 'متن غير موجود' };
}

export default async function MatnPage({ params }: PageProps) {
  const { id } = await params;
  const numericId = Number(id);
  if (!Number.isInteger(numericId)) notFound();

  const { matns, graphs, details } = getSlice();
  const matn = matns.find((candidate) => candidate.clusterId === numericId);
  const graph = graphs.get(numericId);
  const detail = details.get(numericId);

  if (!matn || !graph) notFound();

  const flagged = graph.nodes.filter((node) => node.needsReview);
  const muallaqEdges = graph.edges.filter((edge) => edge.kind === 'muallaq');

  return (
    <main className="mx-auto max-w-6xl space-y-6 px-5 py-8">
      <nav className="text-sm text-muted">
        <Link href="/" className="hover:text-foreground">
          كل المتون
        </Link>
        <span className="mx-2">/</span>
        <span>مجموعة #{matn.clusterId}</span>
      </nav>

      <header className="space-y-2">
        <h1 className="text-2xl font-semibold leading-snug">{matn.title}</h1>
        <p className="text-sm text-muted">
          الصحابي: {detail?.companion ?? '—'} · البخاري: {matn.hadithNumbers.join('، ')} ·{' '}
          {matn.pathsCount} طريق
          {muallaqEdges.length > 0 ? ' · إسناد معلّق' : ''}
        </p>
      </header>

      {flagged.length > 0 ? (
        <section className="rounded-2xl border border-amber-600/40 bg-amber-500/10 p-4 text-sm leading-relaxed">
          <h2 className="mb-1 font-semibold text-amber-800 dark:text-amber-300">
            ⚠ راوٍ يحتاج مراجعة بشرية ({flagged.length})
          </h2>
          <p className="text-amber-900/90 dark:text-amber-200/90">
            {flagged.map((node) => node.label).join('، ')} — الربط هنا غير مؤكد، والأداة تعرضه
            معلَّمًا ولا تفترض صحته.
          </p>
        </section>
      ) : null}

      <IsnadGraph graph={graph} />

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">نصوص الروايات</h2>
        {detail && detail.hadiths.length > 0 ? (
          detail.hadiths.map((hadith) => (
            <article key={hadith.refNumber} className="rounded-2xl border border-border bg-surface p-5">
              <div className="mb-2 flex items-center gap-2 text-[12px] text-muted">
                <span className="rounded-full border border-border px-2 py-0.5">
                  البخاري {hadith.refNumber}
                </span>
                <span>النص كما ورد في المصدر، بلا تصحيح ولا اختصار</span>
              </div>
              <p className="mb-3 text-[12px] leading-relaxed text-muted">{hadith.isnadText}</p>
              <p className="text-[17px] leading-loose">{hadith.matnText}</p>
            </article>
          ))
        ) : (
          <p className="text-sm text-muted">لا توجد نصوص محفوظة لهذه المجموعة.</p>
        )}
      </section>

      <p className="text-[12px] leading-relaxed text-muted">
        الاتجاه: النبي ﷺ في الأعلى، والأسهم تنزل مع الزمن حتى شيخ البخاري ثم البخاري نفسه. الراوي
        المشترك عقدة واحدة مهما تعددت الطرق.
      </p>
    </main>
  );
}
