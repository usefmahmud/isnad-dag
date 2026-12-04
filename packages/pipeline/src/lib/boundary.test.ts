import { describe, expect, it } from 'vitest';

import { resolveBoundary } from './boundary';
import { buildView, locateFragment, snapCut } from './snap';

/**
 * Real vocalised Bukhari text: hand-written strings pass rules that the actual
 * print fails, so every case here starts from the source string itself.
 */
const BUKHARI_1 =
  'حَدَّثَنَا الْحُمَيْدِيُّ عَبْدُ اللَّهِ بْنُ الزُّبَيْرِ ، قَالَ : حَدَّثَنَا سُفْيَانُ ، قَالَ : حَدَّثَنَا يَحْيَى بْنُ سَعِيدٍ الْأَنْصَارِيُّ ، قَالَ : أَخْبَرَنِي مُحَمَّدُ بْنُ إِبْرَاهِيمَ التَّيْمِيُّ ، أَنَّهُ سَمِعَ عَلْقَمَةَ بْنَ وَقَّاصٍ اللَّيْثِيَّ ، يَقُولُ : سَمِعْتُ عُمَرَ بْنَ الْخَطَّابِ رَضِيَ اللَّهُ عَنْهُ عَلَى الْمِنْبَرِ، قَالَ : سَمِعْتُ رَسُولَ اللَّهِ صَلَّى اللَّهُ عَلَيْهِ وَسَلَّمَ، يَقُولُ : " إِنَّمَا الْأَعْمَالُ بِالنِّيَّاتِ، وَإِنَّمَا لِكُلِّ امْرِئٍ مَا نَوَى';

const BUKHARI_2 =
  'حَدَّثَنَا عَبْدُ اللَّهِ بْنُ يُوسُفَ، قَالَ أَخْبَرَنَا مَالِكٌ، عَنْ هِشَامِ بْنِ عُرْوَةَ، عَنْ أَبِيهِ، عَنْ عَائِشَةَ أُمِّ الْمُؤْمِنِينَ ـ رضى الله عنها ـ أَنَّ الْحَارِثَ بْنَ هِشَامٍ ـ رضى الله عنه ـ سَأَلَ رَسُولَ اللَّهِ صلى الله عليه وسلم فَقَالَ يَا رَسُولَ اللَّهِ كَيْفَ يَأْتِيكَ الْوَحْىُ';

describe('resolveBoundary — hints beat typing', () => {
  it('cuts exactly where a diacritic-free hint starts, and slices from the source', () => {
    const goldCut = BUKHARI_1.indexOf('إِنَّمَا');
    const boundary = resolveBoundary(BUKHARI_1, { hint: 'إنما الأعمال بالنيات وإنما لكل', offset: null });
    expect(boundary.cut).toBe(goldCut);
    expect(boundary.method).toBe('hint');
    expect(boundary.problems).toEqual([]);
    expect(BUKHARI_1.startsWith(boundary.isnadText.replace(' :', ' :'))).toBe(true);
    expect(BUKHARI_1.endsWith(boundary.matnText)).toBe(true);
    expect(boundary.isnadText.endsWith('يَقُولُ')).toBe(true);
    expect(boundary.matnText.startsWith('إِنَّمَا')).toBe(true);
  });

  it('honours a story matn that starts after the Companion, not after a marker', () => {
    const goldCut = BUKHARI_2.indexOf('أَنَّ الْحَارِثَ');
    const boundary = resolveBoundary(BUKHARI_2, {
      hint: 'أن الحارث بن هشام سأل رسول الله',
      offset: null,
    });
    expect(boundary.cut).toBe(goldCut);
    expect(boundary.matnText.startsWith('أَنَّ الْحَارِثَ')).toBe(true);
    expect(boundary.isnadText).toContain('عَائِشَةَ');
  });

  it('uses the model offset to pick the right occurrence of a repeated hint', () => {
    const source =
      'حَدَّثَنَا مُسَدَّدٌ قَالَ حَدَّثَنَا يَحْيَى عَنْ هِشَامٍ قَالَ قَالَ رَسُولُ اللَّهِ صلى الله عليه وسلم : إِنَّمَا بُعِثْتُ لِأُتَمِّمَ مَكَارِمَ الْأَخْلَاقِ';
    const forward = resolveBoundary(source, { hint: 'إنما بعثت لأتمم مكارم', offset: source.indexOf('إِنَّمَا') });
    expect(forward.cut).toBe(source.indexOf('إِنَّمَا'));
    // A wildly wrong offset must not move a hint that only occurs once.
    const wrongOffset = resolveBoundary(source, { hint: 'إنما بعثت لأتمم مكارم', offset: 3 });
    expect(wrongOffset.cut).toBe(source.indexOf('إِنَّمَا'));
  });
});

describe('resolveBoundary — fallbacks', () => {
  it('snaps a raw offset that lands inside a word', () => {
    const goldCut = BUKHARI_1.indexOf('إِنَّمَا');
    const boundary = resolveBoundary(BUKHARI_1, { hint: null, offset: goldCut + 2 });
    expect(boundary.method).toBe('offset');
    expect(boundary.cut).toBe(goldCut);
  });

  it('falls back to the legacy matn text when neither hint nor offset resolves', () => {
    const goldCut = BUKHARI_1.indexOf('إِنَّمَا');
    const boundary = resolveBoundary(BUKHARI_1, { matnFallback: 'إنما الأعمال بالنيات' });
    expect(boundary.method).toBe('matn_text');
    expect(boundary.cut).toBe(goldCut);
  });

  it('flags instead of guessing when nothing can be located', () => {
    const boundary = resolveBoundary(BUKHARI_1, { hint: 'كلام مختلق لا وجود له في النص' });
    expect(boundary.cut).toBe(0);
    expect(boundary.problems).toContain('boundary not located in the source');
  });

  it('reports an empty matn instead of inventing one', () => {
    const boundary = resolveBoundary(BUKHARI_1, { hint: null, offset: BUKHARI_1.length });
    expect(boundary.matnText).toBe('');
    expect(boundary.problems).toContain('empty matn');
  });
});

describe('snap helpers', () => {
  it('never returns an index inside a word', () => {
    const cut = snapCut(BUKHARI_1, BUKHARI_1.indexOf('إِنَّمَا') + 3);
    expect(cut).toBe(BUKHARI_1.indexOf('إِنَّمَا'));
  });

  it('maps a normalised view position back to the original index', () => {
    const view = buildView('قَالَ : إِنَّمَا');
    expect(view.view).toBe('قال انما');
    expect(view.map[0]).toBe(0);
    expect(view.map[4]).toBe(8); // the «إ» after «قال : »
  });

  it('locates a fragment whose vocalisation differs from the source', () => {
    const hit = locateFragment(BUKHARI_1, 'حدثنا سفيان قال حدثنا يحيي');
    expect(hit).not.toBeNull();
    expect(BUKHARI_1.slice(hit!.start, hit!.end)).toBe('حَدَّثَنَا سُفْيَانُ ، قَالَ : حَدَّثَنَا يَحْيَى');
  });
});
