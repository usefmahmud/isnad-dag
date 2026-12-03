import { describe, expect, it } from 'vitest';

import type { RawHadith } from '@isnad/shared';

import { resolveExtraction } from './extract-chain-llm-offsets';
import type { RawExtractionOffsets } from './lib/llm-offsets';

/** Real vocalised Bukhari 1, cut by hand at «إنما الأعمال». */
const source: RawHadith = {
  id: 'bukhari:1',
  book: 'bukhari',
  refNumber: 1,
  refLabel: '1',
  sourceNumber: 1,
  chapter: null,
  arabicText:
    'حَدَّثَنَا الْحُمَيْدِيُّ عَبْدُ اللَّهِ بْنُ الزُّبَيْرِ ، قَالَ : حَدَّثَنَا سُفْيَانُ ، قَالَ : حَدَّثَنَا يَحْيَى بْنُ سَعِيدٍ الْأَنْصَارِيُّ ، قَالَ : أَخْبَرَنِي مُحَمَّدُ بْنُ إِبْرَاهِيمَ التَّيْمِيُّ ، أَنَّهُ سَمِعَ عَلْقَمَةَ بْنَ وَقَّاصٍ اللَّيْثِيَّ ، يَقُولُ : سَمِعْتُ عُمَرَ بْنَ الْخَطَّابِ رَضِيَ اللَّهُ عَنْهُ عَلَى الْمِنْبَرِ، قَالَ : سَمِعْتُ رَسُولَ اللَّهِ صَلَّى اللَّهُ عَلَيْهِ وَسَلَّمَ، يَقُولُ : " إِنَّمَا الْأَعْمَالُ بِالنِّيَّاتِ، وَإِنَّمَا لِكُلِّ امْرِئٍ مَا نَوَى',
};

const modelAnswer: RawExtractionOffsets = {
  ref_number: 'bukhari:1',
  // A model that counted badly on purpose: the hint is what must save the cut.
  matn_start_offset: 379,
  matn_start_hint: 'إنما الأعمال بالنيات وإنما لكل امرئ',
  chains: [
    {
      kind: 'main',
      links: [
        // Diacritic-free names: located in the source and re-sliced verbatim.
        { raw_name: 'الحميدي عبد الله بن الزبير', transmission_term: 'حدثنا' },
        { raw_name: 'سفيان', transmission_term: 'حدثنا' },
        { raw_name: 'يحيى بن سعيد الأنصاري', transmission_term: 'حدثنا' },
        { raw_name: 'محمد بن إبراهيم التيمي', transmission_term: 'أخبرني' },
        { raw_name: 'علقمة بن وقاص الليثي', transmission_term: 'سمع' },
        { raw_name: 'عمر بن الخطاب', transmission_term: 'سمعت' },
      ],
    },
  ],
  confidence: 0.9,
  notes: null,
};

describe('resolveExtraction — v3 offsets', () => {
  it('cuts the boundary from the hint and keeps both halves verbatim', () => {
    const resolved = resolveExtraction(modelAnswer, source);
    const goldCut = source.arabicText.indexOf('إِنَّمَا');
    expect(resolved.cut).toBe(goldCut);
    expect(resolved.method).toBe('hint');
    expect(resolved.problems).toEqual([]);
    expect(resolved.isnadText.endsWith('يَقُولُ')).toBe(true);
    expect(resolved.matnText.startsWith('إِنَّمَا الْأَعْمَالُ')).toBe(true);
    expect(source.arabicText.startsWith(resolved.isnadText)).toBe(true);
    expect(source.arabicText.endsWith(resolved.matnText)).toBe(true);
  });

  it('re-slices every diacritic-free name from the source', () => {
    const resolved = resolveExtraction(modelAnswer, source);
    const names = resolved.chains[0]!.links.map((link) => link.rawName);
    expect(names[0]).toBe('الْحُمَيْدِيُّ عَبْدُ اللَّهِ بْنُ الزُّبَيْرِ');
    expect(names[5]).toBe('عُمَرَ بْنَ الْخَطَّابِ');
    for (const name of names) expect(resolved.isnadText).toContain(name);
    expect(resolved.chains[0]!.links.every((link) => !link.unresolved)).toBe(true);
  });

  it('flags a name that is not in the isnad instead of inventing one', () => {
    const resolved = resolveExtraction(
      {
        ...modelAnswer,
        chains: [
          {
            kind: 'main',
            links: [...modelAnswer.chains[0]!.links, { raw_name: 'رجل مجهول تماما', transmission_term: 'عن' }],
          },
        ],
      },
      source,
    );
    expect(resolved.missingNames).toEqual(['رجل مجهول تماما']);
    expect(resolved.problems.some((problem) => problem.includes('name not found verbatim'))).toBe(true);
    expect(resolved.chains[0]!.links.at(-1)!.unresolved).toBe(true);
  });

  it('keeps the Prophet out of the narrator row', () => {
    const resolved = resolveExtraction(
      {
        ...modelAnswer,
        chains: [
          {
            kind: 'main',
            links: [
              ...modelAnswer.chains[0]!.links,
              { raw_name: 'رسول الله صلى الله عليه وسلم', transmission_term: 'سمعت' },
            ],
          },
        ],
      },
      source,
    );
    expect(resolved.problems.some((problem) => problem.includes('prophet is not a link'))).toBe(true);
  });

  it('falls back to the offset when the hint cannot be located', () => {
    const goldCut = source.arabicText.indexOf('إِنَّمَا');
    const resolved = resolveExtraction(
      // Three characters in: inside the word's own harakat, the usual drift.
      { ...modelAnswer, matn_start_hint: 'كلام لا وجود له', matn_start_offset: goldCut + 3 },
      source,
    );
    expect(resolved.method).toBe('offset');
    expect(resolved.cut).toBe(goldCut);
  });

  it('accepts an empty matn (isnad-only record) without inventing text', () => {
    const resolved = resolveExtraction(
      { ...modelAnswer, matn_start_hint: '', matn_start_offset: source.arabicText.length, chains: [modelAnswer.chains[0]!] },
      source,
    );
    expect(resolved.matnText).toBe('');
    expect(resolved.problems).toContain('empty matn');
  });
});

describe('resolveExtraction — the rules own the boundary (D15)', () => {
  it('adopts the rules prefix even when the model hint points elsewhere', () => {
    const rules = {
      isnadText: source.arabicText.slice(0, source.arabicText.indexOf(' : " إِنَّمَا')),
      matnText: '—',
    };
    // matnText is the sentinel, so the model hint is used…
    const withSentinel = resolveExtraction(modelAnswer, source, rules);
    expect(withSentinel.method).toBe('hint');
    // …but a real rules matn wins over the model's hint.
    const composed = resolveExtraction(
      { ...modelAnswer, matn_start_hint: 'كلام لا وجود له', matn_start_offset: null },
      source,
      { isnadText: rules.isnadText, matnText: 'إِنَّمَا الْأَعْمَالُ بِالنِّيَّاتِ، وَإِنَّمَا' },
    );
    expect(composed.method).toBe('rules');
    expect(composed.cut).toBe(source.arabicText.indexOf('إِنَّمَا'));
    expect(composed.matnText.startsWith('إِنَّمَا')).toBe(true);
    expect(composed.problems).toEqual([]);
  });

  it('flags a name the model placed after the rules boundary', () => {
    const rules = { isnadText: source.arabicText.slice(0, source.arabicText.indexOf('قَالَ : حَدَّثَنَا يَحْيَى')), matnText: '—' };
    const composed = resolveExtraction(modelAnswer, source, { ...rules, matnText: 'قَالَ : حَدَّثَنَا يَحْيَى بْنُ سَعِيدٍ' });
    expect(composed.problems.some((problem) => problem.startsWith('name after the boundary'))).toBe(true);
  });
});
