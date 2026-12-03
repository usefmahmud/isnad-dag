import { describe, expect, it } from 'vitest';

import type { RawHadith } from '@isnad/shared';

import { dropLinksOutsideIsnad, looksLikeProphet, normalizeSpace, validateExtraction } from './extract-chain-llm';
import type { RawExtraction } from './lib/llm';

const source: RawHadith = {
  id: 'bukhari:1',
  book: 'bukhari',
  refNumber: 1,
  refLabel: '1',
  sourceNumber: 1,
  arabicText:
    'حَدَّثَنَا الْحُمَيْدِيُّ عَبْدُ اللَّهِ بْنُ الزُّبَيْرِ ، قَالَ : حَدَّثَنَا سُفْيَانُ ، قَالَ : حَدَّثَنَا يَحْيَى بْنُ سَعِيدٍ الْأَنْصَارِيُّ ، قَالَ : أَخْبَرَنِي مُحَمَّدُ بْنُ إِبْرَاهِيمَ التَّيْمِيُّ ، أَنَّهُ سَمِعَ عَلْقَمَةَ بْنَ وَقَّاصٍ اللَّيْثِيَّ ، يَقُولُ : إِنَّمَا الْأَعْمَالُ بِالنِّيَّاتِ، وَإِنَّمَا لِكُلِّ امْرِئٍ مَا نَوَى، فَمَنْ كَانَتْ هِجْرَتُهُ إِلَى دُنْيَا',
  chapter: null,
};

const good: RawExtraction = {
  ref_number: 'bukhari:1',
  isnad_text: 'حَدَّثَنَا الْحُمَيْدِيُّ عَبْدُ اللَّهِ بْنُ الزُّبَيْرِ ، قَالَ : حَدَّثَنَا سُفْيَانُ',
  matn_text: 'إِنَّمَا الْأَعْمَالُ بِالنِّيَّاتِ',
  chains: [
    {
      kind: 'main',
      links: [
        { raw_name: 'الْحُمَيْدِيُّ عَبْدُ اللَّهِ بْنُ الزُّبَيْرِ', transmission_term: 'حدثنا' },
        { raw_name: 'سُفْيَانُ', transmission_term: 'حدثنا' },
      ],
    },
  ],
  confidence: 0.9,
  notes: null,
};

describe('dropLinksOutsideIsnad', () => {
  it('keeps the links the rules isnad contains and reports the rest', () => {
    const isnad = 'حَدَّثَنَا الْحُمَيْدِيُّ عَبْدُ اللَّهِ بْنُ الزُّبَيْرِ ، قَالَ : حَدَّثَنَا سُفْيَانُ';
    const { extraction, dropped } = dropLinksOutsideIsnad(good, isnad);
    expect(dropped).toEqual([]);
    expect(extraction.chains[0]!.links).toHaveLength(2);
  });

  it('drops a narrator the boundary cut off, and flags the chain', () => {
    const shortIsnad = 'حَدَّثَنَا الْحُمَيْدِيُّ عَبْدُ اللَّهِ بْنُ الزُّبَيْرِ';
    const { extraction, dropped } = dropLinksOutsideIsnad(good, shortIsnad);
    expect(dropped).toEqual(['سُفْيَانُ']);
    expect(extraction.chains[0]!.links.map((link) => link.raw_name)).toEqual([
      'الْحُمَيْدِيُّ عَبْدُ اللَّهِ بْنُ الزُّبَيْرِ',
    ]);
  });

  it('matches without diacritics, so a case ending is not a reason to drop', () => {
    const isnad = 'حَدَّثَنَا الحميدي عبد الله بن الزبير ، قال : حدثنا سفيان';
    expect(dropLinksOutsideIsnad(good, isnad).dropped).toEqual([]);
  });

  it('returns no chain when every link falls outside the boundary', () => {
    const { extraction, dropped } = dropLinksOutsideIsnad(good, 'حَدَّثَنَا');
    expect(dropped).toHaveLength(2);
    expect(extraction.chains).toHaveLength(0);
  });
});

describe('validateExtraction', () => {
  it('accepts a verbatim answer', () => {
    expect(validateExtraction(good, source, source.id)).toEqual([]);
  });

  it('rejects a name that is not a verbatim slice of the isnad', () => {
    const bad: RawExtraction = {
      ...good,
      chains: [{ kind: 'main', links: [{ raw_name: 'الحميدي', transmission_term: 'حدثنا' }] }],
    };
    expect(validateExtraction(bad, source, source.id)).toContain(
      'chain 0 link 0: الحميدي may be truncated',
    );
  });

  it('accepts a diacritic-only difference, because snapVerbatim restores the slice', () => {
    const corrected: RawExtraction = {
      ...good,
      chains: [
        { kind: 'main', links: [{ raw_name: 'الْحُمَيْدِيُّ عَبْدِ اللَّهِ بْنِ الزُّبَيْرِ', transmission_term: 'حدثنا' }] },
      ],
    };
    expect(validateExtraction(corrected, source, source.id)).toEqual([]);
  });

  it('rejects the Prophet as a link', () => {
    const bad: RawExtraction = {
      ...good,
      isnad_text: `${good.isnad_text} ، قَالَ : سَمِعْتُ رَسُولَ اللَّهِ صَلَّى اللَّهُ عَلَيْهِ وَسَلَّمَ`,
      chains: [
        {
          kind: 'main',
          links: [
            ...good.chains[0]!.links,
            { raw_name: 'رَسُولَ اللَّهِ صَلَّى اللَّهُ عَلَيْهِ وَسَلَّمَ', transmission_term: 'سمعت' },
          ],
        },
      ],
    };
    expect(validateExtraction(bad, source, source.id).some((problem) => problem.includes('prophet'))).toBe(
      true,
    );
  });

  it('rejects an answer for another hadith', () => {
    expect(validateExtraction({ ...good, ref_number: 'bukhari:2' }, source, source.id)).toContain(
      'ref_number bukhari:2 != bukhari:1',
    );
  });

  it('rejects an isnad that is not a slice of the source', () => {
    expect(
      validateExtraction({ ...good, isnad_text: 'حَدَّثَنَا رَجُلٌ مُخْتَلَقٌ' }, source, source.id),
    ).toContain('isnad_text is not a slice of the source');
  });

  it('accepts a matn that dropped an inline honorific but starts in the right place', () => {
    const dropped: RawExtraction = {
      ...good,
      matn_text: 'إِنَّمَا الْأَعْمَالُ بِالنِّيَّاتِ، وَإِنَّمَا لِكُلِّ امْرِئٍ مَا نَوَى',
    };
    expect(validateExtraction(dropped, source, source.id)).toEqual([]);
  });

  it('rejects a matn that starts somewhere else', () => {
    const shifted: RawExtraction = { ...good, matn_text: 'كَذِبٌ لَا يُوجَدُ فِي النَّصِّ' };
    expect(validateExtraction(shifted, source, source.id)).toContain('matn_text head is not in the source');
  });
});

describe('helpers', () => {
  it('detects prophet clauses only where the name starts with one', () => {
    expect(looksLikeProphet('رَسُولَ اللَّهِ صَلَّى اللَّهُ عَلَيْهِ وَسَلَّمَ')).toBe(true);
    expect(looksLikeProphet('النبي ﷺ')).toBe(true);
    expect(looksLikeProphet('عَبْدُ اللَّهِ بْنُ الزُّبَيْرِ')).toBe(false);
  });

  it('collapses whitespace without touching diacritics', () => {
    expect(normalizeSpace('  سُفْيَانُ   بْنُ  عُيَيْنَةَ ')).toBe('سُفْيَانُ بْنُ عُيَيْنَةَ');
  });
});
