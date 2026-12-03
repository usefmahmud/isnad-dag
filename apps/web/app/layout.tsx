import { DISCLAIMER_AR, SITE_NAME } from '@isnad/shared';
import type { Metadata } from 'next';
import type { ReactNode } from 'react';

import './globals.css';

export const metadata: Metadata = {
  title: SITE_NAME,
  description: DISCLAIMER_AR,
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="ar" dir="rtl">
      <body>{children}</body>
    </html>
  );
}
