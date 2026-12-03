/**
 * Character-level Arabic primitives.
 *
 * They live alone in this module so that the key functions (`arabic.ts`) and the
 * term lexicon (`terms.ts`) can both use them without importing each other —
 * `terms.ts` must not depend on `arabic.ts`, because `arabic.ts` needs the term
 * surfaces to decide whether a leading و is a conjunction.
 *
 * Rule that governs the whole file: nothing here is display text. Every
 * function produces a lossy value or a single-character test.
 */

/** Harakat, Quranic annotation marks, the superscript alef and tatweel. */
const DIACRITIC_CLASS = '\u0610-\u061a\u064b-\u065f\u0670\u06d6-\u06ed\u0640';

const DIACRITIC_TEST = new RegExp(`[${DIACRITIC_CLASS}]`);
const DIACRITIC_ALL = new RegExp(`[${DIACRITIC_CLASS}]`, 'g');

/** True for a character that carries no matching value (haraka, tatweel, …). */
export function isArabicDiacritic(char: string): boolean {
  return DIACRITIC_TEST.test(char);
}

/** Removes harakat, Quranic marks and tatweel. Never call it on display text. */
export function stripDiacritics(text: string): string {
  return text.replace(DIACRITIC_ALL, '');
}

const ALEF_FORMS = /[\u0622\u0623\u0625\u0671]/g;
const ALEF_MAQSURA = /\u0649/g;
const TA_MARBUTA = /\u0629/g;
const HAMZA_ON_WAW = /\u0624/g;
const HAMZA_ON_YA = /\u0626/g;
const STANDALONE_HAMZA = /\u0621/g;

/** أ إ آ ٱ → ا. One-to-one, so offsets survive. */
export function normalizeAlif(text: string): string {
  return text.replace(ALEF_FORMS, '\u0627');
}

/** ى → ي. */
export function normalizeYa(text: string): string {
  return text.replace(ALEF_MAQSURA, '\u064a');
}

/** ة → ه. */
export function normalizeTaMarbuta(text: string): string {
  return text.replace(TA_MARBUTA, '\u0647');
}

/** ؤ → و, ئ → ي, standalone ء removed. Orthographic variance, not stemming. */
export function normalizeHamza(text: string): string {
  return text
    .replace(HAMZA_ON_WAW, '\u0648')
    .replace(HAMZA_ON_YA, '\u064a')
    .replace(STANDALONE_HAMZA, '');
}

/** Arabic and Latin punctuation, quotation marks and dashes. */
export const PUNCTUATION = /[\u060c\u061b\u061f.,:;!?()[\]{}"'«»\u2013\u2014\u2026\u06d4|/\\-]/g;

/** Whitespace-collapsed, otherwise untouched. For display-safe comparisons. */
export function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}
