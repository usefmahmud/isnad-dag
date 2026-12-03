/**
 * Arabic-aware search normalisation for the browser.
 *
 * The stored text keeps its full tashkeel (decisions.md D4); this helper only
 * builds a *search key* — the displayed text is never mutated.
 */
export function searchKey(input: string): string {
  return input
    // strip tashkeel (harakat), tanween, shadda, sukun, superscript alef
    .replace(/[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED]/g, '')
    // tatweel
    .replace(/\u0640/g, '')
    // alef variants -> bare alef
    .replace(/[\u0622\u0623\u0625\u0671]/g, '\u0627')
    // alef maqsura -> ya
    .replace(/\u0649/g, '\u064A')
    // ta marbuta -> ha
    .replace(/\u0629/g, '\u0647')
    // hamza forms -> drop the seat
    .replace(/[\u0624\u0626]/g, '\u0621')
    // Arabic-Indic digits -> ASCII
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    // collapse whitespace
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** True when every whitespace-separated term of the query appears in the haystack. */
export function matchesQuery(haystack: string, query: string): boolean {
  const q = searchKey(query);
  if (!q) return true;
  const hay = searchKey(haystack);
  return q.split(' ').every((term) => hay.includes(term));
}
