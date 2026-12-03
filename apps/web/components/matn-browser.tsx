'use client';

import { type MatnSummary } from '@isnad/shared';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';

import { matchesQuery } from '../lib/arabic-search';

type Book = 'all' | 'bukhari' | 'muslim';
type SortKey = 'cluster' | 'paths_desc' | 'paths_asc' | 'title' | 'number';

const BOOK_LABELS: Record<Book, string> = {
  all: 'الكل',
  bukhari: 'صحيح البخاري',
  muslim: 'صحيح مسلم',
};

const SORT_LABELS: Record<SortKey, string> = {
  cluster: 'ترتيب المجموعات',
  paths_desc: 'عدد الطرق: الأكثر أولًا',
  paths_asc: 'عدد الطرق: الأقل أولًا',
  title: 'أبجديًا بالعنوان',
  number: 'رقم الحديث',
};

function firstNumber(matn: MatnSummary): number {
  const parsed = Number.parseInt(matn.hadithNumbers[0] ?? '', 10);
  return Number.isNaN(parsed) ? Number.MAX_SAFE_INTEGER : parsed;
}

export function MatnBrowser({ matns }: { matns: MatnSummary[] }) {
  const [query, setQuery] = useState('');
  const [book, setBook] = useState<Book>('all');
  const [sort, setSort] = useState<SortKey>('cluster');
  const [limit, setLimit] = useState(40);
  const [restored, setRestored] = useState(false);

  // a new query, filter or sort starts the window over
  useEffect(() => setLimit(40), [query, book, sort]);

  // restore the last browse state (search, book, sort) after a round-trip to a matn page
  useEffect(() => {
    try {
      const saved = JSON.parse(window.localStorage.getItem('isnad:browse') ?? '{}') as {
        q?: string;
        book?: Book;
        sort?: SortKey;
      };
      if (saved.sort && saved.sort in SORT_LABELS) setSort(saved.sort);
      if (saved.book && saved.book in BOOK_LABELS) setBook(saved.book);
      if (typeof saved.q === 'string') setQuery(saved.q);
    } catch {
      /* private mode / disabled storage — the defaults are fine */
    }
    setRestored(true);
  }, []);

  useEffect(() => {
    if (!restored) return;
    try {
      window.localStorage.setItem('isnad:browse', JSON.stringify({ q: query, book, sort }));
    } catch {
      /* ignore quota/private-mode failures */
    }
  }, [query, book, sort, restored]);

  const visible = useMemo(() => {
    const filtered = matns.filter((matn) => {
      if (book !== 'all' && matn.book !== book) return false;
      const haystack = [matn.title, matn.preview, matn.hadithNumbers.join(' ')].join(' \n ');
      return matchesQuery(haystack, query);
    });

    const sorted = [...filtered];
    switch (sort) {
      case 'paths_desc':
        sorted.sort((a, b) => b.pathsCount - a.pathsCount || a.clusterId - b.clusterId);
        break;
      case 'paths_asc':
        sorted.sort((a, b) => a.pathsCount - b.pathsCount || a.clusterId - b.clusterId);
        break;
      case 'title':
        sorted.sort((a, b) => a.title.localeCompare(b.title, 'ar'));
        break;
      case 'number':
        sorted.sort((a, b) => firstNumber(a) - firstNumber(b) || a.clusterId - b.clusterId);
        break;
      default:
        sorted.sort((a, b) => a.clusterId - b.clusterId);
    }
    return sorted;
  }, [matns, book, query, sort]);

  return (
    <section className="space-y-5">
      <div className="space-y-3 rounded-2xl border border-border bg-surface p-4">
        <div className="flex flex-wrap items-center gap-3">
          <label className="relative flex-1 min-w-[240px]">
            <span className="sr-only">ابحث في المتون</span>
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="ابحث في عنوان المتن أو نصه أو رقم الحديث…"
              className="w-full rounded-xl border border-border bg-background px-4 py-2.5 text-sm outline-none transition focus:border-amber-600/60"
            />
          </label>
          <label className="flex items-center gap-2 text-sm text-muted">
            <span>الترتيب</span>
            <select
              value={sort}
              onChange={(event) => setSort(event.target.value as SortKey)}
              className="rounded-xl border border-border bg-background px-3 py-2 text-sm"
            >
              {(Object.keys(SORT_LABELS) as SortKey[]).map((key) => (
                <option key={key} value={key}>
                  {SORT_LABELS[key]}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {(Object.keys(BOOK_LABELS) as Book[]).map((key) => (
            <button
              key={key}
              type="button"
              onClick={() => setBook(key)}
              aria-pressed={book === key}
              className={
                book === key
                  ? 'rounded-full border border-amber-600/60 bg-amber-600/10 px-3 py-1 text-xs font-medium'
                  : 'rounded-full border border-border px-3 py-1 text-xs text-muted transition hover:border-amber-600/40'
              }
            >
              {BOOK_LABELS[key]}
            </button>
          ))}
          <span className="ms-auto text-xs text-muted">
            {visible.length} من {matns.length} متنًا
          </span>
        </div>
      </div>

      {visible.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-border bg-surface p-6 text-sm text-muted">
          لا نتائج مطابقة. جرّب كلمة أقصر أو امسح الفلاتر.
        </p>
      ) : (
        <ul className="space-y-3">
          {visible.slice(0, limit).map((matn) => (
            <li
              key={matn.clusterId}
              className="rounded-2xl border border-border bg-surface p-5 transition hover:border-amber-600/50"
            >
              <Link href={`/matn/${matn.clusterId}`} className="block space-y-2">
                <div className="flex items-start justify-between gap-4">
                  <h2 className="text-lg font-semibold leading-snug">{matn.title}</h2>
                  <span className="shrink-0 rounded-full border border-border px-2 py-0.5 text-[11px] text-muted">
                    {matn.pathsCount} طريق
                  </span>
                </div>
                <p className="line-clamp-2 text-sm leading-relaxed text-muted">{matn.preview}</p>
                <p className="text-[12px] text-muted">
                  {BOOK_LABELS[matn.book as Book] ?? matn.book}: {matn.hadithNumbers.join('، ')} — مجموعة #
                  {matn.clusterId}
                </p>
              </Link>
            </li>
          ))}
        </ul>
      )}

      {visible.length > limit ? (
        <div className="flex justify-center">
          <button
            type="button"
            onClick={() => setLimit((current) => current + 40)}
            className="rounded-full border border-border px-4 py-2 text-sm text-muted transition hover:border-amber-600/50"
          >
            عرض 40 متنًا إضافيًا (متاح {visible.length - limit})
          </button>
        </div>
      ) : null}
    </section>
  );
}
