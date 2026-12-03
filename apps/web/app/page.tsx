import { DISCLAIMER_AR, SITE_NAME } from '@isnad/shared';

export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-2xl flex-col justify-center gap-8 px-6 py-16">
      <header className="space-y-3">
        <p className="text-sm text-muted">مشروع تجريبي — المرحلة 0</p>
        <h1 className="text-4xl font-semibold tracking-tight">{SITE_NAME}</h1>
        <p className="text-lg leading-relaxed">
          خريطة تفاعلية لطرق الأسانيد في صحيحَي البخاري ومسلم: تختار متنًا، فتظهر كل
          الطرق من النبي ﷺ إلى شيخ المصنف، ويتجمّع الراوي المشترك في عقدة واحدة.
        </p>
      </header>

      <section className="rounded-xl border border-border bg-white/40 p-5 text-sm leading-relaxed text-muted dark:bg-white/5">
        {DISCLAIMER_AR}
      </section>

      <footer className="text-sm text-muted">
        الواجهة تحت الإنشاء — قاعدة البيانات والـ pipeline لسه مبتدأوش.
      </footer>
    </main>
  );
}
