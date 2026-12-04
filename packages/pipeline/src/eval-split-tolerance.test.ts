import { describe, expect, it } from 'vitest';

import { countWords, locateCut } from './eval-split-tolerance';

/**
 * The tolerant metric is a contract: a cut one word either side of the gold cut
 * is a different `exact` number and the same `tolerant` number. These tests pin
 * the two things that can silently break it — how a word is counted, and where
 * the predicted cut is located inside the source.
 */

const SOURCE =
  'حَدَّثَنَا عَبْدُ اللَّهِ، قَالَ حَدَّثَنَا مَالِكٌ، عَنْ نَافِعٍ، عَنِ ابْنِ عُمَرَ، قَالَ قَالَ رَسُولُ اللَّهِ صلى الله عليه وسلم "بُنِيَ الإِسْلَامُ عَلَى خَمْسٍ"';

describe('countWords', () => {
  it('does not count a lone tatweel or a quote mark as a word', () => {
    expect(countWords('قَالَ ـ "بُنِيَ"')).toBe(2);
    expect(countWords('')).toBe(0);
  });

  it('counts a vocalised word once', () => {
    expect(countWords('حَدَّثَنَا عَبْدُ اللَّهِ')).toBe(3);
  });
});

describe('locateCut', () => {
  it('lands on the first letter after the isnad, not on the trimmed quote', () => {
    const isnad = 'حَدَّثَنَا عَبْدُ اللَّهِ، قَالَ حَدَّثَنَا مَالِكٌ، عَنْ نَافِعٍ، عَنِ ابْنِ عُمَرَ، قَالَ قَالَ رَسُولُ اللَّهِ صلى الله عليه وسلم';
    const located = locateCut(SOURCE, { isnadText: isnad, matnText: 'بُنِيَ الإِسْلَامُ عَلَى خَمْسٍ', reasons: [] });
    expect(located).not.toBeNull();
    // The gold convention keeps the opening quote with the isnad.
    expect(SOURCE.slice(located!.cut, located!.cut + 1)).toBe('ب');
    expect(located!.verbatim).toBe(true);
  });

  it('returns null rather than guessing when the matn head is not in the source', () => {
    const located = locateCut(SOURCE, { isnadText: '', matnText: 'نص ليس في المصدر', reasons: [] });
    expect(located).toBeNull();
  });

  it('separates a one-word shift from an exact hit', () => {
    const goldIsnad = 'حَدَّثَنَا عَبْدُ اللَّهِ، قَالَ حَدَّثَنَا مَالِكٌ، عَنْ نَافِعٍ، عَنِ ابْنِ عُمَرَ،';
    const shifted = `${goldIsnad} قَالَ`;
    const goldWords = countWords(goldIsnad);
    const shiftedWords = countWords(shifted);
    expect(shiftedWords - goldWords).toBe(1);
  });
});
