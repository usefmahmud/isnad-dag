import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { normalizeAlif, stripDiacritics } from './arabic';
import {
  FILLER_SURFACES,
  LINK_SURFACES,
  MATN_START_MARKERS,
  MATN_START_REGEXPS,
  SAMA_SURFACES,
  TAHWIL_MARKER,
  TRANSMISSION_TERMS,
  lookupTerm,
  termLookupKey,
  termsFixture,
  TransmissionTermSchema,
} from './terms';

/** Inserts a fatha after every character: a lookup must ignore it. */
function diacritize(surface: string): string {
  return Array.from(surface)
    .map((char) => `${char}\u064e`)
    .join('');
}

describe('transmission-term lexicon', () => {
  it('has at least 12 terms and every row validates', () => {
    expect(TRANSMISSION_TERMS.length).toBeGreaterThanOrEqual(12);
    for (const term of TRANSMISSION_TERMS) {
      expect(() => TransmissionTermSchema.parse(term)).not.toThrow();
    }
  });

  it('ranks a hearing verb above a link particle above a filler', () => {
    const haddathana = lookupTerm('حدثنا');
    const an = lookupTerm('عن');
    const qala = lookupTerm('قال');
    expect(haddathana?.strength).toBeGreaterThan(an?.strength ?? 0);
    expect(an?.strength).toBeGreaterThan(qala?.strength ?? 0);
  });

  it('marks the tahwil marker as a standalone letter, not a term', () => {
    expect(TAHWIL_MARKER).toBe('ح');
    expect(lookupTerm('ح')).toBeNull();
  });

  it('splits the lists by kind without overlap', () => {
    const sets = [SAMA_SURFACES, LINK_SURFACES, FILLER_SURFACES];
    for (const surface of sets.flat()) {
      expect(sets.filter((set) => set.includes(surface))).toHaveLength(1);
    }
  });

  it.each(TRANSMISSION_TERMS.map((term) => [term.surface, term.canonical] as const))(
    'resolves %s to %s in three surface forms',
    (surface, canonical) => {
      expect(lookupTerm(surface)?.canonical).toBe(canonical);
      expect(lookupTerm(diacritize(surface))?.canonical).toBe(canonical);
      expect(lookupTerm(normalizeAlif(surface))?.canonical).toBe(canonical);
      expect(lookupTerm(`و${surface}`)?.canonical).toBe(canonical);
    },
  );

  it('does not resolve a narrator name to a term', () => {
    expect(lookupTerm('أنس')).toBeNull();
    expect(lookupTerm('سفيان')).toBeNull();
    expect(lookupTerm('عبد الله')).toBeNull();
  });

  it('keeps termLookupKey stable and diacritic-free', () => {
    expect(termLookupKey('حَدَّثَنَا')).toBe('حدثنا');
    expect(termLookupKey('وَحَدَّثَنَا')).toBe('حدثنا');
    expect(termLookupKey('أَخْبَرَنَا،')).toBe('اخبرنا');
    expect(termLookupKey('حدثنا')).not.toMatch(/[\u064b-\u0652]/);
  });
});

describe('matn-start markers', () => {
  it('compiles one regex per marker and matches real text', () => {
    expect(MATN_START_REGEXPS).toHaveLength(MATN_START_MARKERS.length);
    const view = stripDiacritics('حَدَّثَنَا مُسَدَّدٌ قَالَ قَالَ رَسُولُ اللَّهِ صَلَّى اللَّهُ عَلَيْهِ وَسَلَّمَ');
    const matched = MATN_START_REGEXPS.some((pattern) => {
      pattern.lastIndex = 0;
      return pattern.test(view);
    });
    expect(matched).toBe(true);
  });

  it('covers the qala-rasul and an-al-nabi families', () => {
    const ids = MATN_START_MARKERS.map((marker) => marker.id);
    expect(ids).toContain('qala-rasul-allah');
    expect(ids).toContain('an-al-nabi');
    expect(ids).toContain('kana-al-nabi');
  });

  it('does not fire on a name that merely contains the letters', () => {
    const view = stripDiacritics('عَنْ عُمَرَ بْنِ الْخَطَّابِ');
    const anNabi = MATN_START_REGEXPS[3] as RegExp;
    anNabi.lastIndex = 0;
    expect(anNabi.test(view)).toBe(false);
  });
});

describe('single source of truth', () => {
  const pipelineSrc = resolve(import.meta.dirname, '../../pipeline/src');

  function sourceFiles(dir: string): string[] {
    if (!existsSync(dir)) return [];
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = resolve(dir, entry.name);
      if (entry.isDirectory()) return sourceFiles(path);
      if (!entry.name.endsWith('.ts')) return [];
      if (entry.name.endsWith('.test.ts')) return [];
      return [path];
    });
  }

  it('finds no hard-coded term list outside the lexicon', () => {
    const files = sourceFiles(pipelineSrc);
    expect(files.length).toBeGreaterThan(0);
    const violations: string[] = [];

    for (const path of files) {
      const text = readFileSync(path, 'utf8')
        // Comments legitimately mention terms («حدثنا»); only code counts.
        .replace(/\/\*[\s\S]*?\*\//g, ' ')
        .replace(/\/\/[^\n]*/g, ' ');
      const literals = [...text.matchAll(/['"]([^'"\n]{2,40})['"]/g)].map(
        (match) => match[1] as string,
      );
      const isTerm = (literal: string): boolean =>
        TRANSMISSION_TERMS.some(
          (term) => term.surface === literal || stripDiacritics(term.surface) === literal,
        );
      // Three or more adjacent term literals is a re-declared list; single
      // grammar words like «أن» inside a phrase check are not.
      for (let index = 0; index + 2 < literals.length; index += 1) {
        const window = literals.slice(index, index + 3);
        if (window.every(isTerm)) {
          violations.push(`${path}: term list at literal ${index} (${window.join(', ')})`);
          break;
        }
      }
    }
    expect(violations).toEqual([]);
  });
});

describe('generated fixture', () => {
  const fixturePath = resolve(import.meta.dirname, 'fixtures/transmission-terms.json');

  it('matches the module (regenerate with UPDATE_TERMS_FIXTURE=1)', () => {
    const expected = termsFixture();
    if (process.env.UPDATE_TERMS_FIXTURE === '1') {
      mkdirSync(resolve(import.meta.dirname, 'fixtures'), { recursive: true });
      writeFileSync(fixturePath, `${JSON.stringify(expected, null, 2)}\n`, 'utf8');
    }
    expect(existsSync(fixturePath)).toBe(true);
    const actual = JSON.parse(readFileSync(fixturePath, 'utf8')) as unknown;
    expect(actual).toEqual(expected);
  });
});
