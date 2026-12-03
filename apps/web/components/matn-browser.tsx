'use client';

import { type MatnSummary } from '@isnad/shared';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';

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

const PAGE_SIZE = 40;
const STORAGE_KEY = 'isnad:browse';

interface Props {
  items: MatnSummary[];
  total: number;
  query: { q: string; book: Book; sort: SortKey; page: number };
  corpusSize: number;
}

export function MatnBrowser({ items, total, query, corpusSize }: Props) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [term, setTerm] = useState(query.q);
  const firstRender = useRef(true);

  // keep the input in sync when the URL changes from outside (back/forward, restored state)
  useEffect(() => setTerm(query.q), [query.q]);

  const push = (next: Partial<{ q: string; book: Book; sort: SortKey; page: number }>) => {
    const params = new URLSearchParams(searchParams?.toString() ?? '');
    const merged = { q: query.q, book: query.book, sort: query.sort, page: 1, ...next };
    if (merged.q) params.set('q', merged.q);
    else params.delete('q');
    if (merged.book !== 'all') params.set('book', merged.book);
    else params.delete('book');
    if (merged.sort !== 'cluster') params.set('sort', merged.sort);
    else params.delete('sort');
    if (merged.page > 1) params.set('page', String(merged.page));
    else params.delete('page');
    router.replace(params.toString() ? `/?${params.toString()}` : '/', { scroll: false });
  };

  // debounce typing so the server is not hit on every keystroke
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    if (term === query.q) return;
    const timer = window.setTimeout(() => push({ q: term }), 320);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [term]);

  // remember the last browse state so a round-trip to a matn page restores it
  useEffect(() => {
    try {
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ q: query.q, book: query.book, sort: query.sort }),
      );
    } catch {
      /* private mode / disabled storage — the URL still carries the state */
    }
  }, [query.q, query.book, query.sort]);

  // first visit: bring back what the reader left behind
  useEffect(() => {
    if (query.q || query.book !== 'all' || query.sort !== 'cluster') return;
    try {
      const saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}') as {
        q?: string;
        book?: Book;
        sort?: SortKey;
      };
      const params = new URLSearchParams();
      if (saved.q) params.set('q', saved.q);
      if (saved.book && saved.book !== 'all') params.set('book', saved.book);
      if (saved.sort && saved.sort !== 'cluster') params.set('sort', saved.sort);
      if (params.toString()) router.replace(`/?${params.toString()}`, { scroll: false });
    } catch {
      /* ignore */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const shown = items.length;

  return (
    <section className="space-y-5">
      <div className="space-y-3 rounded-2xl border border-border bg-surface p-4">
        <div className="flex flex-wrap items-center gap-3">
          <label className="relative flex-1 min-w-[240px]">
            <span className="sr-only">ابحث في المتون</span>
            <input
              type="search"
              value={term}
              onChange={(event) => setTerm(event.target.value)}
              placeholder="ابحث في عنوان المتن أو نصه أو رقم الحديث…"
              className="w-full rounded-xl border border-border bg-background px-4 py-2.5 text-sm outline-none transition focus:border-amber-600/60"
            />
          </label>
          <label className="flex items-center gap-2 text-sm text-muted">
            <span>الترتيب</span>
            <select
              value={query.sort}
              onChange={(event) => push({ sort: event.target.value as SortKey })}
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
              onClick={() => push({ book: key })}
              aria-pressed={query.book === key}
              className={
                query.book === key
                  ? 'rounded-full border border-amber-600/60 bg-amber-600/10 px-3 py-1 text-xs font-medium'
                  : 'rounded-full border border-border px-3 py-1 text-xs text-muted transition hover:border-amber-600/40'
              }
            >
              {BOOK_LABELS[key]}
            </button>
          ))}
          <span className="ms-auto text-xs text-muted">
            {shown} من {total} متنًا
            {total !== corpusSize ? ` (الفهرس ${corpusSize.toLocaleString('ar-EG')})` : ''}
          </span>
        </div>
      </div>

      {total === 0 ? (
        <p className="rounded-2xl border border-dashed border-border bg-surface p-6 text-sm text-muted">
          لا نتائج مطابقة. جرّب كلمة أقصر أو امسح الفلاتر.
        </p>
      ) : (
        <ul className="space-y-3">
          {items.map((matn) => (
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

      {total > shown ? (
        <div className="flex justify-center">
          <button
            type="button"
            onClick={() => push({ page: Math.floor(shown / PAGE_SIZE) + 1 })}
            className="rounded-full border border-border px-4 py-2 text-sm text-muted transition hover:border-amber-600/50"
          >
            عرض {PAGE_SIZE} متنًا إضافيًا (متاح {(total - shown).toLocaleString('ar-EG')})
          </button>
        </div>
      ) : null}
    </section>
  );
}
