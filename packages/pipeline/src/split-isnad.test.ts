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

  // —— D13 boundary convention: the isnad ends at the chain, not at a marker ——
  // Every string below is a verbatim Bukhari/Muslim record from gold-50, so the
  // tests measure the convention and not a regex written to fit itself.

  it('stops at the Companion when the «أن» clause is the story, not a link', () => {
    // bukhari:2 — «أن الحارث بن هشام سأل رسول الله» is the report's own story.
    const arabicText =
      'حَدَّثَنَا عَبْدُ اللَّهِ بْنُ يُوسُفَ، قَالَ أَخْبَرَنَا مَالِكٌ، عَنْ هِشَامِ بْنِ عُرْوَةَ، عَنْ أَبِيهِ، عَنْ عَائِشَةَ أُمِّ الْمُؤْمِنِينَ ـ رضى الله عنها ـ أَنَّ الْحَارِثَ بْنَ هِشَامٍ ـ رضى الله عنه ـ سَأَلَ رَسُولَ اللَّهِ صلى الله عليه وسلم فَقَالَ يَا رَسُولَ اللَّهِ كَيْفَ يَأْتِيكَ الْوَحْىُ';

    const result = splitHadith({ ...base, arabicText });

    expect(result.matnText.startsWith('أَنَّ الْحَارِثَ بْنَ هِشَامٍ')).toBe(true);
    expect(result.isnadText.endsWith('رضى الله عنها ـ')).toBe(true);
  });

  it('continues the chain through a bare «أن» that a speech verb carries', () => {
    // bukhari:4 — «أن جابر بن عبد الله الأنصاري، قال» is still the chain.
    const arabicText =
      'قَالَ ابْنُ شِهَابٍ وَأَخْبَرَنِي أَبُو سَلَمَةَ بْنُ عَبْدِ الرَّحْمَنِ، أَنَّ جَابِرَ بْنَ عَبْدِ اللَّهِ الأَنْصَارِيَّ، قَالَ ـ وَهُوَ يُحَدِّثُ عَنْ فَتْرَةِ الْوَحْىِ، فَقَالَ ـ فِي حَدِيثِهِ " بَيْنَا أَنَا أَمْشِي، إِذْ سَمِعْتُ صَوْتًا';

    const result = splitHadith({ ...base, arabicText });

    // The print parenthesises the aside with a dash, so «قال» opens the matn.
    expect(result.matnText.startsWith('قَالَ ـ وَهُوَ يُحَدِّثُ')).toBe(true);
  });

  it('keeps a story matn whole when the Prophet is named inside it', () => {
    // bukhari:12 — «أن رجلا سأل النبي ﷺ» names the Prophet in the matn.
    const arabicText =
      'حَدَّثَنَا عَمْرُو بْنُ خَالِدٍ، قَالَ حَدَّثَنَا اللَّيْثُ، عَنْ يَزِيدَ، عَنْ أَبِي الْخَيْرِ، عَنْ عَبْدِ اللَّهِ بْنِ عَمْرٍو ـ رضى الله عنهما ـ أَنَّ رَجُلاً، سَأَلَ النَّبِيَّ صلى الله عليه وسلم أَىُّ الإِسْلاَمِ خَيْرٌ قَالَ " تُطْعِمُ الطَّعَامَ';

    const result = splitHadith({ ...base, arabicText });

    expect(result.isnadText.endsWith('رضى الله عنهما ـ')).toBe(true);
    expect(result.matnText.startsWith('أَنَّ رَجُلاً')).toBe(true);
  });

  it('ends the isnad on the Prophet when the honorific is missing', () => {
    // bukhari:4313 — «أن رسول الله قام يوم الفتح»، i.e. no ﷺ and no قال.
    const arabicText =
      'حَدَّثَنَا إِسْحَاقُ، حَدَّثَنَا أَبُو عَاصِمٍ، عَنِ ابْنِ جُرَيْجٍ، قَالَ أَخْبَرَنِي حَسَنُ بْنُ مُسْلِمٍ، عَنْ مُجَاهِدٍ، أَنَّ رَسُولَ اللَّهِ قَامَ يَوْمَ الْفَتْحِ فَقَالَ " إِنَّ اللَّهَ حَرَّمَ مَكَّةَ يَوْمَ خَلَقَ السَّمَوَاتِ وَالأَرْضَ';

    const result = splitHadith({ ...base, arabicText });

    expect(result.isnadText.endsWith('أَنَّ رَسُولَ اللَّهِ')).toBe(true);
    expect(result.matnText.startsWith('قَامَ يَوْمَ الْفَتْحِ')).toBe(true);
    expect(result.boundary).toBe('prophet-marker');
  });

  it('stops at the name when the segmenter swallows a tafsir note', () => {
    // bukhari:5 — «عن ابن عباس، في قوله تعالى {…}» : the note is the matn.
    const arabicText =
      'حَدَّثَنَا مُوسَى بْنُ إِسْمَاعِيلَ، قَالَ حَدَّثَنَا أَبُو عَوَانَةَ، قَالَ حَدَّثَنَا مُوسَى بْنُ أَبِي عَائِشَةَ، قَالَ حَدَّثَنَا سَعِيدُ بْنُ جُبَيْرٍ، عَنِ ابْنِ عَبَّاسٍ، فِي قَوْلِهِ تَعَالَى { لاَ تُحَرِّكْ بِهِ لِسَانَكَ لِتَعْجَلَ بِهِ } قَالَ كَانَ رَسُولُ اللَّهِ صلى الله عليه وسلم يُعَالِجُ مِنَ التَّنْزِيلِ شِدَّةً';

    const result = splitHadith({ ...base, arabicText });

    expect(result.isnadText.endsWith('عَنِ ابْنِ عَبَّاسٍ')).toBe(true);
    expect(result.matnText.startsWith('فِي قَوْلِهِ تَعَالَى')).toBe(true);
  });

  it('stops at the narrator when the report is an abridgement', () => {
    // muslim:9 — «بهذا الإسناد مثله غير أن…» is the matn of a shortened report.
    const arabicText =
      'حَدَّثَنَا مُحَمَّدُ بْنُ عَبْدِ اللَّهِ بْنِ نُمَيْرٍ، حَدَّثَنَا مُحَمَّدُ بْنُ بِشْرٍ، حَدَّثَنَا أَبُو حَيَّانَ التَّيْمِيُّ، بِهَذَا الإِسْنَادِ مِثْلَهُ غَيْرَ أَنَّ فِي رِوَايَتِهِ " إِذَا وَلَدَتِ الأَمَةُ بَعْلَهَا "';

    const result = splitHadith({ ...base, arabicText });

    expect(result.isnadText.endsWith('أَبُو حَيَّانَ التَّيْمِيُّ')).toBe(true);
    expect(result.matnText.startsWith('بِهَذَا الإِسْنَادِ')).toBe(true);
  });

  it('treats «زوج النبي ﷺ» as an apposition, not as the handover', () => {
    // muslim:611.01 — «حدثتني عائشة، زوج النبي ﷺ أن رسول الله ﷺ…».
    const arabicText =
      'قَالَ عُرْوَةُ وَلَقَدْ حَدَّثَتْنِي عَائِشَةُ، زَوْجُ النَّبِيِّ صلى الله عليه وسلم أَنَّ رَسُولَ اللَّهِ صلى الله عليه وسلم كَانَ يُصَلِّي الْعَصْرَ وَالشَّمْسُ فِي حُجْرَتِهَا';

    const result = splitHadith({ ...base, arabicText });

    expect(result.isnadText).toContain('حَدَّثَتْنِي عَائِشَةُ');
    expect(result.matnText.startsWith('كَانَ يُصَلِّي الْعَصْرَ')).toBe(true);
  });

  it('does not pull the cut into the matn from a second sanad printed inside it', () => {
    // bukhari:10 — after the first handover the matn re-cites the hadith with a
    // fresh «وقال عبد الأعلى عن داود…» chain; that must not move the boundary.
    const arabicText =
      'حَدَّثَنَا آدَمُ بْنُ أَبِي إِيَاسٍ، قَالَ حَدَّثَنَا شُعْبَةُ، عَنْ عَبْدِ اللَّهِ بْنِ أَبِي السَّفَرِ، وَإِسْمَاعِيلَ، عَنِ الشَّعْبِيِّ، عَنْ عَبْدِ اللَّهِ بْنِ عَمْرٍو رضى الله عنهما عَنِ النَّبِيِّ صلى الله عليه وسلم قَالَ " الْمُسْلِمُ مَنْ سَلِمَ الْمُسْلِمُونَ مِنْ لِسَانِهِ وَيَدِهِ " قَالَ وَقَالَ أَبُو مُعَاوِيَةَ حَدَّثَنَا دَاوُدُ عَنْ عَامِرٍ عَنْ عَبْدِ اللَّهِ عَنِ النَّبِيِّ صلى الله عليه وسلم قَالَ " الْمُسْلِمُ مَنْ سَلِمَ الْمُسْلِمُونَ "';

    const result = splitHadith({ ...base, arabicText });

    expect(result.matnText.startsWith('الْمُسْلِمُ مَنْ سَلِمَ الْمُسْلِمُونَ')).toBe(true);
    expect(result.isnadText).not.toContain('أَبُو مُعَاوِيَةَ');
  });

  it('renders a muallaq head and its hanging matn', () => {
    // bukhari:188 — «وقال أبو موسى دعا النبي ﷺ…» — one hanging link, no chain.
    const arabicText =
      'وَقَالَ أَبُو مُوسَى دَعَا النَّبِيُّ صلى الله عليه وسلم بِقَدَحٍ فِيهِ مَاءٌ، فَغَسَلَ يَدَيْهِ وَوَجْهَهُ فِيهِ';

    const result = splitHadith({ ...base, arabicText });

    expect(result.isnadText).toBe('وَقَالَ أَبُو مُوسَى');
    expect(result.matnText.startsWith('دَعَا النَّبِيُّ')).toBe(true);
  });
});
