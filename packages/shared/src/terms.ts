import { z } from 'zod';

import { normalizeAlif, normalizeTaMarbuta, normalizeYa, stripDiacritics } from './text';

/**
 * The transmission-term lexicon: the **only** place in the repo where a term's
 * surface forms exist as literals.
 *
 * The splitter and the chain segmenter both match on these lists. Duplicated
 * lists drift, and a drifted list silently changes segmentation — which is why
 * a test greps the pipeline sources for hard-coded term literals and fails.
 */

/**
 * `sama` = a hearing verb (حدثنا/أخبرنا/سمعت…): the narrator below definitely
 * heard his shaykh. `link` = «عن» / «أن»: transmission without an explicit
 * hearing claim. `filler` = «قال» and friends: a speech verb that introduces
 * the next narrator but carries no hearing claim.
 */
export const TermKindSchema = z.enum(['sama', 'link', 'filler']);
export type TermKind = z.infer<typeof TermKindSchema>;

/**
 * Which narrator the term may introduce.
 * - `not-prophet`: a hearing verb is never followed by «رسول الله» as a
 *   narrator slot (he is the graph root, not a row in the chain).
 * - `anyone`: «عن» and «قال» can introduce the Prophet ﷺ («عن النبي»).
 */
export const AcceptsFromSchema = z.enum(['anyone', 'not-prophet']);
export type AcceptsFrom = z.infer<typeof AcceptsFromSchema>;

export const TransmissionTermSchema = z.object({
  /** The form as printed in the sources, diacritics included. */
  surface: z.string().min(2),
  /** Dictionary form, never displayed. */
  canonical: z.string().min(2),
  kind: TermKindSchema,
  /** 3 = hearing verb, 2 = link particle, 1 = speech filler. */
  strength: z.number().int().min(1).max(3),
  acceptsFrom: AcceptsFromSchema,
  notes: z.string().default(''),
});

export type TransmissionTerm = z.infer<typeof TransmissionTermSchema>;

const TERM_ROWS: readonly TransmissionTerm[] = [
  // — hearing verbs (سماع) —
  {
    surface: 'حدثنا',
    canonical: 'حدثنا',
    kind: 'sama',
    strength: 3,
    acceptsFrom: 'not-prophet',
    notes: 'plural of the compiler addressing his shaykh; the strongest claim',
  },
  {
    surface: 'حدثني',
    canonical: 'حدثني',
    kind: 'sama',
    strength: 3,
    acceptsFrom: 'not-prophet',
    notes: 'first person: one shaykh only',
  },
  {
    surface: 'حدثتنا',
    canonical: 'حدثنا',
    kind: 'sama',
    strength: 3,
    acceptsFrom: 'not-prophet',
    notes: 'feminine/plural variant',
  },
  {
    surface: 'حدثتني',
    canonical: 'حدثني',
    kind: 'sama',
    strength: 3,
    acceptsFrom: 'not-prophet',
    notes: 'feminine variant of حدثني',
  },
  {
    surface: 'أخبرنا',
    canonical: 'أخبرنا',
    kind: 'sama',
    strength: 3,
    acceptsFrom: 'not-prophet',
    notes: 'Bukhari treats أخبرنا and حدثنا as equivalent',
  },
  {
    surface: 'أخبرني',
    canonical: 'أخبرني',
    kind: 'sama',
    strength: 3,
    acceptsFrom: 'not-prophet',
    notes: 'first person: one shaykh only',
  },
  {
    surface: 'أخبرتنا',
    canonical: 'أخبرنا',
    kind: 'sama',
    strength: 3,
    acceptsFrom: 'not-prophet',
    notes: 'feminine/plural variant',
  },
  {
    surface: 'أخبرتني',
    canonical: 'أخبرني',
    kind: 'sama',
    strength: 3,
    acceptsFrom: 'not-prophet',
    notes: 'feminine variant of أخبرني',
  },
  {
    surface: 'أنبأنا',
    canonical: 'أنبأنا',
    kind: 'sama',
    strength: 3,
    acceptsFrom: 'not-prophet',
    notes: 'less frequent than أخبرنا; treated as same strength',
  },
  {
    surface: 'أنبأني',
    canonical: 'أنبأني',
    kind: 'sama',
    strength: 3,
    acceptsFrom: 'not-prophet',
    notes: 'first person singular',
  },
  {
    surface: 'نبأنا',
    canonical: 'نبأنا',
    kind: 'sama',
    strength: 3,
    acceptsFrom: 'not-prophet',
    notes: 'short form of أنبأنا',
  },
  {
    surface: 'نبأني',
    canonical: 'نبأني',
    kind: 'sama',
    strength: 3,
    acceptsFrom: 'not-prophet',
    notes: 'short form, first person',
  },
  {
    surface: 'حدثناه',
    canonical: 'حدثنا',
    kind: 'sama',
    strength: 3,
    acceptsFrom: 'not-prophet',
    notes: 'object-pronoun form; extremely common at the head of a repeat («وحدثناه فلان»)',
  },
  {
    surface: 'حدثنيه',
    canonical: 'حدثني',
    kind: 'sama',
    strength: 3,
    acceptsFrom: 'not-prophet',
    notes: 'first person with the object pronoun',
  },
  {
    surface: 'أخبرناه',
    canonical: 'أخبرنا',
    kind: 'sama',
    strength: 3,
    acceptsFrom: 'not-prophet',
    notes: 'object-pronoun form of أخبرنا',
  },
  {
    surface: 'أخبرنيه',
    canonical: 'أخبرني',
    kind: 'sama',
    strength: 3,
    acceptsFrom: 'not-prophet',
    notes: 'first person with the object pronoun',
  },
  {
    surface: 'أنبأناه',
    canonical: 'أنبأنا',
    kind: 'sama',
    strength: 3,
    acceptsFrom: 'not-prophet',
    notes: 'object-pronoun form of أنبأنا',
  },
  {
    surface: 'سمعت',

    canonical: 'سمعت',
    kind: 'sama',
    strength: 3,
    acceptsFrom: 'anyone',
    notes: '«سمعت رسول الله» is a legitimate matn-start marker, so the term itself may introduce the Prophet',
  },
  {
    surface: 'سمع',
    canonical: 'سمع',
    kind: 'sama',
    strength: 3,
    acceptsFrom: 'anyone',
    notes: 'third person singular',
  },
  {
    surface: 'سمعنا',
    canonical: 'سمعنا',
    kind: 'sama',
    strength: 3,
    acceptsFrom: 'anyone',
    notes: 'first person plural',
  },
  {
    surface: 'سمعوا',
    canonical: 'سمعوا',
    kind: 'sama',
    strength: 3,
    acceptsFrom: 'anyone',
    notes: 'third person plural',
  },
  // — link particles —
  {
    surface: 'عن',
    canonical: 'عن',
    kind: 'link',
    strength: 2,
    acceptsFrom: 'anyone',
    notes: 'transmission without an explicit hearing claim; also «عن النبي»',
  },
  {
    surface: 'أن',
    canonical: 'أن',
    kind: 'link',
    strength: 2,
    acceptsFrom: 'anyone',
    notes: '«أن رسول الله» opens the matn; «أن فلانا» continues the chain',
  },
  {
    surface: 'أنه',
    canonical: 'أنه',
    kind: 'link',
    strength: 2,
    acceptsFrom: 'anyone',
    notes: 'pronoun form, ends the name before it',
  },
  {
    surface: 'أنها',
    canonical: 'أنها',
    kind: 'link',
    strength: 2,
    acceptsFrom: 'anyone',
    notes: 'feminine pronoun form',
  },
  {
    surface: 'أنهم',
    canonical: 'أنهم',
    kind: 'link',
    strength: 2,
    acceptsFrom: 'anyone',
    notes: 'plural pronoun form',
  },
  {
    surface: 'أنهما',
    canonical: 'أنهما',
    kind: 'link',
    strength: 2,
    acceptsFrom: 'anyone',
    notes: 'dual pronoun form',
  },
  // — speech fillers —
  {
    surface: 'قال',
    canonical: 'قال',
    kind: 'filler',
    strength: 1,
    acceptsFrom: 'anyone',
    notes: 'no hearing claim; a chain joined only by قال is still connected',
  },
  {
    surface: 'قالت',
    canonical: 'قالت',
    kind: 'filler',
    strength: 1,
    acceptsFrom: 'anyone',
    notes: 'feminine',
  },
  {
    surface: 'قالا',
    canonical: 'قالا',
    kind: 'filler',
    strength: 1,
    acceptsFrom: 'anyone',
    notes: 'dual: two narrators speaking together',
  },
  {
    surface: 'قالوا',
    canonical: 'قالوا',
    kind: 'filler',
    strength: 1,
    acceptsFrom: 'anyone',
    notes: 'plural',
  },
  {
    surface: 'يقول',
    canonical: 'يقول',
    kind: 'filler',
    strength: 1,
    acceptsFrom: 'anyone',
    notes: 'imperfect form, common before «سمعت»',
  },
  {
    surface: 'تقول',
    canonical: 'تقول',
    kind: 'filler',
    strength: 1,
    acceptsFrom: 'anyone',
    notes: 'feminine imperfect',
  },
  {
    surface: 'يقولون',
    canonical: 'يقولون',
    kind: 'filler',
    strength: 1,
    acceptsFrom: 'anyone',
    notes: 'plural imperfect',
  },
  {
    surface: 'تقولون',
    canonical: 'تقولون',
    kind: 'filler',
    strength: 1,
    acceptsFrom: 'anyone',
    notes: 'plural feminine imperfect',
  },
  // — object-pronoun verbs: they close the name before them and open no slot —
  {
    surface: 'أخبره',
    canonical: 'أخبره',
    kind: 'filler',
    strength: 1,
    acceptsFrom: 'anyone',
    notes: '«أخبره فلان» — the pronoun object ends the current name',
  },
  {
    surface: 'أخبرها',
    canonical: 'أخبرها',
    kind: 'filler',
    strength: 1,
    acceptsFrom: 'anyone',
    notes: 'feminine pronoun object',
  },
  {
    surface: 'أخبرهم',
    canonical: 'أخبرهم',
    kind: 'filler',
    strength: 1,
    acceptsFrom: 'anyone',
    notes: 'plural pronoun object',
  },
  {
    surface: 'أخبرهما',
    canonical: 'أخبرهما',
    kind: 'filler',
    strength: 1,
    acceptsFrom: 'anyone',
    notes: 'dual pronoun object',
  },
  {
    surface: 'حدثه',
    canonical: 'حدثه',
    kind: 'filler',
    strength: 1,
    acceptsFrom: 'anyone',
    notes: '«حدثه فلان» — pronoun object ends the name',
  },
  {
    surface: 'حدثها',
    canonical: 'حدثها',
    kind: 'filler',
    strength: 1,
    acceptsFrom: 'anyone',
    notes: 'feminine pronoun object',
  },
  {
    surface: 'حدثهم',
    canonical: 'حدثهم',
    kind: 'filler',
    strength: 1,
    acceptsFrom: 'anyone',
    notes: 'plural pronoun object',
  },
  {
    surface: 'حدثهما',
    canonical: 'حدثهما',
    kind: 'filler',
    strength: 1,
    acceptsFrom: 'anyone',
    notes: 'dual pronoun object',
  },
];

/** Zod-validated at module load: a typo in the table fails the build. */
export const TRANSMISSION_TERMS: readonly TransmissionTerm[] = z.array(TransmissionTermSchema).parse(TERM_ROWS);

/** Terms that end a name and start a new slot, in the order the segmenter uses. */
export const SAMA_SURFACES: readonly string[] = TRANSMISSION_TERMS.filter(
  (term) => term.kind === 'sama',
).map((term) => term.surface);

export const LINK_SURFACES: readonly string[] = TRANSMISSION_TERMS.filter(
  (term) => term.kind === 'link',
).map((term) => term.surface);

export const FILLER_SURFACES: readonly string[] = TRANSMISSION_TERMS.filter(
  (term) => term.kind === 'filler',
).map((term) => term.surface);

/**
 * The tahwil ("conversion") marker: a standalone «ح» between two branches of
 * one isnad. It is punctuation, not a narrator and not a term.
 */
export const TAHWIL_MARKER = 'ح';

/** Matches a standalone ح; a ح inside a word (حدثنا) must not match. */
export const TAHWIL_PATTERN_SOURCE = '(?:^|\\s)ح(?=\\s|$)';

/**
 * Matn-start markers, in the splitter's precedence-free set: every match is a
 * candidate boundary and the splitter decides which one to take.
 */
export const MatnStartMarkerSchema = z.object({
  id: z.string().min(3),
  /** Regex source; matched against diacritic-free text. */
  pattern: z.string().min(3),
  note: z.string().default(''),
});

export type MatnStartMarker = z.infer<typeof MatnStartMarkerSchema>;

const MATN_START_ROWS: readonly MatnStartMarker[] = [
  {
    id: 'qala-rasul-allah',
    pattern: '(?:قال|قالت|يقول|تقول|سمعت|سمع)\\s+رسول\\s+الله',
    note: 'the most common handover to the Prophet ﷺ',
  },
  {
    id: 'qala-al-nabi',
    pattern: '(?:قال|قالت|يقول|تقول)\\s+النبي',
    note: 'same, by the title',
  },
  {
    id: 'an-rasul-allah',
    pattern: 'عن\\s+رسول\\s+الله',
    note: 'link form: «عن رسول الله ﷺ»',
  },
  {
    id: 'an-al-nabi',
    pattern: 'عن\\s+النبي',
    note: 'link form by the title',
  },
  {
    id: 'anna-rasul-allah',
    pattern: '(?<!\\S)[أا]ن\\s+رسول\\s+الله',
    note: '«أن رسول الله ﷺ» — the أن belongs to the matn clause',
  },
  {
    id: 'anna-al-nabi',
    pattern: '(?<!\\S)[أا]ن\\s+النبي',
    note: '«أن النبي ﷺ»',
  },
  {
    id: 'samitu-al-nabi',
    pattern: 'سمعت\\s+النبي',
    note: 'first person hearing from the Prophet ﷺ',
  },
  {
    id: 'qala-kana-al-nabi',
    pattern: '(?:قال|قالت|يقول|تقول)\\s+كان\\s+(?:النبي|رسول\\s+الله)',
    note: '«قال كان النبي ﷺ» — description, not speech',
  },
  {
    id: 'kana-al-nabi',
    pattern: '(?<!\\S)كان\\s+(?:النبي|رسول\\s+الله)',
    note: '«كان النبي ﷺ يفعل» at the head of a matn',
  },
];

export const MATN_START_MARKERS: readonly MatnStartMarker[] = z
  .array(MatnStartMarkerSchema)
  .parse(MATN_START_ROWS);

/** Compiled matn-start patterns. `g` so callers can iterate every candidate. */
export const MATN_START_REGEXPS: readonly RegExp[] = MATN_START_MARKERS.map(
  (marker) => new RegExp(marker.pattern, 'g'),
);

/**
 * Words that prove a "name" is really a narrative clause («قال أنس إنه
 * ليمنعني…»). Used by the segmenter and by the splitter's last-narrator
 * fallback; one list, so the two cannot disagree.
 */
export const CLAUSE_WORDS: readonly string[] = [
  'إنه',
  'كنت',
  'كنا',
  'ليمنعني',
  'أحدثكم',
  'يحدث',
  'سمعته',
  'قلت',
];

/** Bumped whenever the term table or a matn-start pattern changes. */
export const TERM_LEXICON_VERSION = 2;

/**
 * The lookup key for a term: diacritics gone, alef/ya/ta unified, punctuation
 * dropped, and one leading conjunction removed («وحدثنا» → «حدثنا»).
 */
export function termLookupKey(surface: string): string {
  let key = normalizeTaMarbuta(normalizeYa(normalizeAlif(stripDiacritics(surface)))
    .replace(/[\u060c\u061b\u061f.,:;!?()[\]{}"'«»\u2013\u2014\u2026|/\\-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim());
  // «وحدثنا» / «فقال» — only when something substantial follows, so «و» alone
  // never turns into an empty key.
  key = key.replace(/^[وف](?=[^\s]{2,})/, '');
  return key;
}

const BY_KEY = new Map<string, TransmissionTerm>(
  TRANSMISSION_TERMS.map((term) => [termLookupKey(term.surface), term]),
);

/**
 * Resolves a diacritised, undiacritised or otherwise normalised surface to its
 * canonical term. Returns null for anything that is not a transmission term, so
 * a caller can never treat a narrator name as a term.
 */
export function lookupTerm(surface: string): TransmissionTerm | null {
  return BY_KEY.get(termLookupKey(surface)) ?? null;
}

/** The fixture the splitter/tests read, generated from this module. */
export function termsFixture(): {
  lexiconVersion: number;
  tahwil: { marker: string; pattern: string };
  terms: TransmissionTerm[];
  matnStart: MatnStartMarker[];
} {
  return {
    lexiconVersion: TERM_LEXICON_VERSION,
    tahwil: { marker: TAHWIL_MARKER, pattern: TAHWIL_PATTERN_SOURCE },
    terms: [...TRANSMISSION_TERMS],
    matnStart: [...MATN_START_MARKERS],
  };
}
