import type { Book } from './schemas/book';

/** Arabic site name, single source of truth for the UI and page metadata. */
export const SITE_NAME = 'خريطة الأسانيد';

/**
 * Standing scholarly-integrity note (PLAN §0, §7). It must be visible on every
 * page that shows a graph: the tool shows transmission paths, nothing more.
 */
export const DISCLAIMER_AR = 'الأداة تعرض طرق الحديث فقط ولا تحكم عليه بالصحة أو الضعف.';

/** Fixed id of the root node of every graph (the Prophet ﷺ). */
export const PROPHET_NODE_ID = 'root:prophet';

/** Fixed id of the terminal node for a given compiler. */
export function compilerNodeId(book: Book): `src:${Book}` {
  return `src:${book}`;
}
