import { describe, expect, it } from 'vitest';

import { structuralRange, trimHandoverPrefix } from './structural';

/** Real vocalised text: handover to the Prophet inside the isnad. */
const HANDOVER =
  'حَدَّثَنَا الْحُمَيْدِيُّ عَبْدُ اللَّهِ بْنُ الزُّبَيْرِ ، قَالَ : حَدَّثَنَا سُفْيَانُ ، عَنْ عُمَرَ بْنِ الْخَطَّابِ رَضِيَ اللَّهُ عَنْهُ عَلَى الْمِنْبَرِ، قَالَ : سَمِعْتُ رَسُولَ اللَّهِ صَلَّى اللَّهُ عَلَيْهِ وَسَلَّمَ، يَقُولُ : " إِنَّمَا الْأَعْمَالُ بِالنِّيَّاتِ';

/** Story matn that starts right after the Companion, honorific in between. */
const STORY =
  'حَدَّثَنَا عَبْدُ اللَّهِ بْنُ يُوسُفَ، عَنْ مَالِكٍ، عَنْ عَائِشَةَ أُمِّ الْمُؤْمِنِينَ ـ رضى الله عنها ـ أَنَّ الْحَارِثَ بْنَ هِشَامٍ سَأَلَ رَسُولَ اللَّهِ صلى الله عليه وسلم فَقَالَ يَا رَسُولَ اللَّهِ';

const lastWordEnd = (text: string, word: string): number => text.indexOf(word) + word.length;

describe('structuralRange', () => {
  it('walks the handover clause and stops at the Prophet’s speech', () => {
    const end = lastWordEnd(HANDOVER, 'الْخَطَّابِ');
    const range = structuralRange(HANDOVER, [end]);
    expect(range).not.toBeNull();
    expect(range!.max).toBe(HANDOVER.indexOf('إِنَّمَا'));
    // The conservative cut stops at the first insertion («عَلَى»), before the handover.
    expect(range!.min).toBe(HANDOVER.indexOf('عَلَى'));
    expect(range!.min).toBeLessThan(range!.max);
  });

  it('stops at the first content word after a story matn opens', () => {
    const end = lastWordEnd(STORY, 'الْمُؤْمِنِينَ');
    const range = structuralRange(STORY, [end]);
    expect(range!.max).toBe(STORY.indexOf('أَنَّ الْحَارِثَ'));
    // No handover clause here: the conservative and generous cuts agree.
    expect(range!.min).toBe(range!.max);
  });

  it('returns null without any narrator end', () => {
    expect(structuralRange(HANDOVER, [])).toBeNull();
  });
});

describe('trimHandoverPrefix', () => {
  it('moves a cut that landed before «أن رسول الله ﷺ» past the honorific', () => {
    const text = 'عَنْ أَبِي هُرَيْرَةَ أَنَّ رَسُولَ اللَّهِ صلى الله عليه وسلم كَانَ يَتَوَضَّأُ';
    const cut = text.indexOf('أَنَّ');
    expect(trimHandoverPrefix(text, cut)).toBe(text.indexOf('كَانَ'));
  });

  it('leaves a story matn that opens with «أن فلان» alone', () => {
    const cut = STORY.indexOf('أَنَّ الْحَارِثَ');
    expect(trimHandoverPrefix(STORY, cut)).toBe(cut);
  });

  it('leaves a matn that opens with «قال» and content alone', () => {
    const text = 'عَنْ سَعِيدٍ قَالَ يَوْمَ مَاتَ الْمُغِيرَةُ';
    const cut = text.indexOf('قَالَ');
    expect(trimHandoverPrefix(text, cut)).toBe(cut);
  });
});
