import { describe, expect, it } from 'vitest';

import { matchesQuery, searchKey } from '../lib/arabic-search';

describe('searchKey', () => {
  it('strips tashkeel and tatweel', () => {
    expect(searchKey('الْحَمْدُ لِلَّهِ')).toBe(searchKey('الحمد لله'));
  });

  it('unifies alef, ya and ta marbuta variants', () => {
    expect(searchKey('إِنَّمَا الأَعْمَالُ')).toBe(searchKey('انما الاعمال'));
    expect(searchKey('هدى')).toBe(searchKey('هدي'));
    expect(searchKey('صلاة')).toBe(searchKey('صلاه'));
  });

  it('maps Arabic-Indic digits to ASCII', () => {
    expect(searchKey('حديث ١٢')).toBe('حديث 12');
  });
});

describe('matchesQuery', () => {
  const haystack = 'إِنَّمَا الأَعْمَالُ بِالنِّيَّاتِ';

  it('matches an undiacritised query against diacritised text', () => {
    expect(matchesQuery(haystack, 'النيات')).toBe(true);
  });

  it('matches all whitespace-separated terms', () => {
    expect(matchesQuery(haystack, 'انما النيات')).toBe(true);
    expect(matchesQuery(haystack, 'انما الصيام')).toBe(false);
  });

  it('treats an empty query as "everything"', () => {
    expect(matchesQuery(haystack, '   ')).toBe(true);
  });
});
