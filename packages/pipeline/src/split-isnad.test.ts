import { describe, expect, it } from 'vitest';

import { splitHadith } from './split-isnad';

/**
 * Eight cases for the rules splitter. The Arabic is real Bukhari text (with its
 * tashkeel) wherever a case exists in the book, so the tests do not only pass on
 * strings written to fit the regex.
 */

const base = { hadithId: 'bukhari:0', book: 'bukhari' as const, refNumber: 1, clusterId: 1 };

describe('splitHadith', () => {
  it('cuts right after the honorific and keeps the isnad verbatim', () => {
    const arabicText =
      'حَدَّثَنَا عَبْدُ اللَّهِ بْنُ يُوسُفَ، قَالَ أَخْبَرَنَا مَالِكٌ، عَنْ يَحْيَى بْنِ سَعِيدٍ، عَنْ عُمَرَ، أَنَّ رَسُولَ اللَّهِ صلى الله عليه وسلم قَالَ "إِنَّمَا الأَعْمَالُ بِالنِّيَّةِ"';

    const result = splitHadith({ ...base, arabicText });

    expect(result.isnadText).toContain('حَدَّثَنَا عَبْدُ اللَّهِ بْنُ يُوسُفَ');
    expect(result.isnadText).toContain('صلى الله عليه وسلم');
    expect(result.matnText).toBe('إِنَّمَا الأَعْمَالُ بِالنِّيَّةِ');
    expect(result.needsReview).toBe(false);
    expect(result.confidence).toBeGreaterThan(0.9);
  });

  it('drops the connective and the quote marks between the clause and the matn', () => {
    const arabicText =
      'حدثنا الحميدي قال حدثنا سفيان قال سمعت عمر يقول: سمعت رسول الله صلى الله عليه وسلم، يقول : " بُنِيَ الإِسْلَامُ عَلَى خَمْسٍ "';

    const result = splitHadith({ ...base, arabicText });

    expect(result.matnText).toBe('بُنِيَ الإِسْلَامُ عَلَى خَمْسٍ');
    expect(result.isnadText).toContain('يقول');
  });

  it('does not cut at the first branch of a tahwil record', () => {
    const arabicText =
      'حدثنا يعقوب بن إبراهيم قال حدثنا ابن علية عن عبد العزيز بن صهيب عن أنس عن النبي صلى الله عليه وسلم ح وحدثنا آدم قال حدثنا شعبة عن قتادة عن أنس قال قال النبي صلى الله عليه وسلم "لا يؤمن أحدكم"';

    const result = splitHadith({ ...base, arabicText });

    expect(result.isnadText).toContain('ح وحدثنا آدم');
    expect(result.matnText).toBe('لا يؤمن أحدكم');
  });

  it('accepts a muallaq opening without demanding a sama term', () => {
    const arabicText =
      'قال مالك أخبرني زيد بن أسلم أن عطاء بن يسار أخبره أن أبا سعيد الخدري أخبره أنه سمع رسول الله صلى الله عليه وسلم يقول "إذا أسلم العبد فحسن إسلامه"';

    const result = splitHadith({ ...base, arabicText });

    expect(result.isnadText.startsWith('قال مالك')).toBe(true);
    expect(result.reasons).not.toContain('no_transmission_term');
    expect(result.matnText).toBe('إذا أسلم العبد فحسن إسلامه');
  });

  it('splits on «كان النبي ﷺ» as well as «قال النبي ﷺ»', () => {
    const arabicText =
      'حدثنا محمد بن يوسف قال حدثنا سفيان عن عمرو بن عامر قال سمعت أنسا قال كان النبي صلى الله عليه وسلم يتوضأ عند كل صلاة';

    const result = splitHadith({ ...base, arabicText });

    expect(result.isnadText).toContain('سمعت أنسا');
    expect(result.matnText).toContain('يتوضأ عند كل صلاة');
  });

  it('flags a record it cannot split at all instead of guessing', () => {
    const result = splitHadith({ ...base, arabicText: 'متن بلا إسناد ولا عبارة تحويل' });

    expect(result.confidence).toBe(0);
    expect(result.needsReview).toBe(true);
    expect(result.reasons).toEqual(['no_matn_marker']);
  });

  it('cuts before a narrative clause that follows the last narrator (ref 108)', () => {
    // The M1 slice flagged this record and needed a manual override. M2's
    // trimmer stops at the clause «إنه ليمنعني…», so the boundary is right and
    // no review flag is produced; the curated override stays authoritative.
    const arabicText =
      'حدثنا أبو معمر قال حدثنا عبد الوارث عن عبد العزيز قال أنس إنه ليمنعني أن أحدثكم حديثا كثيرا أن النبي صلى الله عليه وسلم قال "من تعمد علي كذبا"';

    const result = splitHadith({ ...base, arabicText });

    expect(result.needsReview).toBe(false);
    expect(result.isnadText.endsWith('قال أنس')).toBe(true);
    expect(result.matnText.startsWith('إنه ليمنعني')).toBe(true);
  });

  it('finds the boundary after the last narrator when the Prophet is not named', () => {
    const arabicText =
      'حدثنا سعيد بن يحيى قال حدثنا أبي قال حدثنا أبو بردة عن أبي بردة عن أبي موسى رضى الله عنه قال قالوا يا رسول الله أى الإسلام أفضل قال "من سلم المسلمون من لسانه ويده"';

    const result = splitHadith({ ...base, arabicText });

    expect(result.boundary).toBe('last-narrator-marker');
    expect(result.isnadText).toContain('أبي موسى');
    expect(result.matnText.startsWith('قالوا يا رسول الله')).toBe(true);
    expect(result.needsReview).toBe(false);
  });

  it('flags a matn that is too short to be a matn', () => {
    const result = splitHadith({
      ...base,
      arabicText: 'حدثنا فلان عن النبي صلى الله عليه وسلم قال خير',
    });

    expect(result.reasons).toContain('short_matn');
    expect(result.needsReview).toBe(true);
  });
});
