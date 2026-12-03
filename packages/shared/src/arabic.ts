/**
 * Arabic text normalisation — for **matching keys only**.
 *
 * Two rules, both non-negotiable (decisions.md D4/D11):
 *
 * 1. This module never returns text that is meant to be displayed. Every
 *    function here produces a lossy key: diacritics are gone, alef forms are
 *    unified, punctuation is dropped. `raw_name` and the matn shown in the UI
 *    are always slices of the source string; they never pass through here.
 * 2. A key function is pure and idempotent: `key(key(x)) === key(x)` and no
 *    locale, environment or ordering leaks into the result. That property is
 *    asserted in tests, not assumed.
 *
 * Two keys exist because name matching and matn matching fail in different
 * ways. They share one base so a bug in the base cannot diverge between them.
 *
 * The character primitives live in `text.ts`; the term surfaces come from
 * `terms.ts`. Importing the surfaces instead of copying the list is what keeps
 * the conjunction rule here from drifting away from the segmenter.
 */

import {
  FILLER_SURFACES,
  LINK_SURFACES,
  SAMA_SURFACES,
  TAHWIL_MARKER,
} from './terms';
import {
  collapseWhitespace,
  normalizeAlif,
  normalizeHamza,
  normalizeTaMarbuta,
  normalizeYa,
  PUNCTUATION,
  stripDiacritics,
} from './text';

export {
  collapseWhitespace,
  isArabicDiacritic,
  normalizeAlif,
  normalizeHamza,
  normalizeTaMarbuta,
  normalizeYa,
  stripDiacritics,
} from './text';

/** Version of the key algorithms; bump when the output of a key changes. */
export const ARABIC_KEY_VERSION = 1;

/**
 * The shared base of both keys: invisible marks and orthographic variants gone,
 * punctuation turned into a space, whitespace collapsed.
 */
function baseKey(text: string): string {
  return collapseWhitespace(
    normalizeHamza(normalizeTaMarbuta(normalizeYa(normalizeAlif(stripDiacritics(text))))).replace(
      PUNCTUATION,
      ' ',
    ),
  );
}

/**
 * Honorifics that can trail a narrator name inside a chain slot. They belong to
 * the display text; a matching key drops them so «أنس رضي الله عنه» and «أنس»
 * resolve to the same key.
 *
 * Written against the *normalised* form (ى → ي, ة → ه), because it runs after
 * `baseKey`.
 */
const HONORIFIC_SUFFIX =
  /\s*(?:رض[يى]\s+الله\s+عن(?:ه|هما|هم|ها|هن)|رحمه\s+الله|رحمها\s+الله|عليه\s+السلام|عليه\s+الصلاة\s+والسلام|صلي\s+الله\s+عليه\s+وسلم|صلي\s+الله\s+عليه\s+و\s*سلم)(?=\s|$)/g;

/**
 * Terms that may follow a leading conjunction. Restricting the strip to this
 * list is what keeps the key idempotent: a real word that happens to begin with
 * و («ولده», «وائل») is not a conjunction and must survive.
 */
const TERM_AFTER_CONJUNCTION = new Set<string>(
  [...SAMA_SURFACES, ...LINK_SURFACES, ...FILLER_SURFACES, TAHWIL_MARKER].map(baseKey),
);

const LEADING_CONJUNCTION = /(^|\s)[وف](\S+)/g;

function stripLeadingConjunctions(text: string): string {
  return text.replace(LEADING_CONJUNCTION, (whole, lead: string, word: string) =>
    TERM_AFTER_CONJUNCTION.has(word) ? `${lead}${word}` : whole,
  );
}

/**
 * Key for narrator-name matching (alias index, M3-04).
 *
 * Adds two things to the base: honorifics are dropped and a leading و/ف is
 * removed in front of a transmission term, because the sources write «وحدثنا»
 * and «فقال» constantly. It does **not** strip the definite article or any
 * other part of a name: two different names must never collapse into one key.
 */
export function normalizeNameKey(text: string): string {
  return collapseWhitespace(
    stripLeadingConjunctions(baseKey(text).replace(HONORIFIC_SUFFIX, ' ')),
  );
}

/**
 * Key for matn fingerprinting (M4-01).
 *
 * Keeps every word and every digit: two matns that differ in a number are not
 * the same matn. Normalisation is orthographic only — no stemming, no
 * lemmatisation, no stop-word removal.
 */
export function normalizeMatnKey(text: string): string {
  return baseKey(text);
}
