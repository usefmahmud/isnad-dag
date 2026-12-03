import { DISCLAIMER_AR, SITE_NAME } from '@isnad/shared';
import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';

import './globals.css';

export const metadata: Metadata = {
  title: SITE_NAME,
  description: DISCLAIMER_AR,
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="ar" dir="rtl">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        {/* Google Fonts at runtime: no build-time network, and the CSS already
            falls back to Noto Naskh / Amiri if the request fails. */}
        {/* eslint-disable-next-line @next/next/no-page-custom-font */}
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Amiri:wght@400;700&family=Noto+Naskh+Arabic:wght@400;600;700&display=swap"
        />
      </head>
      <body className="flex min-h-dvh flex-col">
        <header className="border-b border-border bg-surface/80 backdrop-blur">
          <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-5 py-3">
            <Link href="/" className="text-lg font-semibold tracking-tight">
              {SITE_NAME}
            </Link>
            <p className="text-xs text-muted">المرحلة 1 — 20 حديثًا من البخاري</p>
          </div>
          {/* Standing scholarly-integrity note: on every page, never dismissible. */}
          <p className="border-t border-border bg-amber-500/10 px-5 py-2 text-center text-[12px] font-semibold text-amber-800 dark:text-amber-300">
            {DISCLAIMER_AR}
          </p>
        </header>

        <div className="flex-1">{children}</div>

        <footer className="border-t border-border px-5 py-4 text-center text-[12px] text-muted">
          النصوص من مجموعة <span dir="ltr">fawazahmed0/hadith-api</span> (Unlicense، نسخة{' '}
          <span dir="ltr">@1</span>) — راجع <span dir="ltr">docs/data-sources.md</span> للمصادر
          والترقيم.
        </footer>
      </body>
    </html>
  );
}
