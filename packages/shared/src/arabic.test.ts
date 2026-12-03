import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  collapseWhitespace,
  normalizeAlif,
  normalizeHamza,
  normalizeMatnKey,
  normalizeNameKey,
  normalizeTaMarbuta,
  normalizeYa,
  stripDiacritics,
} from './arabic';

/**
 * Real source strings (Bukhari, tashkeel intact) so the normaliser is tested on
 * the text it will actually see, not on hand-written clean strings.
 */
const REAL_STRINGS = [
  'حَدَّثَنَا الْحُمَيْدِيُّ عَبْدُ اللَّهِ بْنُ الزُّبَيْرِ، قَالَ حَدَّثَنَا سُفْيَانُ',
  'أَخْبَرَنَا مَالِكٌ عَنْ هِشَامِ بْنِ عُرْوَةَ عَنْ أَبِيهِ عَنْ عَائِشَةَ',
  'أَنَّ رَسُولَ اللَّهِ صَلَّى اللَّهُ عَلَيْهِ وَسَلَّمَ قَالَ',
  'إِنَّمَا الأَعْمَالُ بِالنِّيَّاتِ وَإِنَّمَا لِكُلِّ امْرِئٍ مَا نَوَى',
  'كَانَ النَّبِيُّ صَلَّى اللَّهُ عَلَيْهِ وَسَلَّمَ إِذَا أَوَى إِلَى فِرَاشِهِ',
  'قَالَ أَبُو عَبْدِ اللَّهِ وَقَالَ بَعْضُ النَّاسِ',
  'عَلْقَمَةَ بْنَ وَقَّاصٍ اللَّيْثِيَّ رَضِيَ اللَّهُ عَنْهُ',
  'سُفْيَانُ الثَّوْرِيُّ عَنْ مَنْصُورٍ عَنْ إِبْرَاهِيمَ',
];

/** 25+ cases across every transformation this module performs. */
const CASES: Array<{ input: string; key: string; why: string }> = [
  { input: 'مُحَمَّدٌ', key: 'محمد', why: 'harakat' },
  { input: 'الْأَنْصَارِيُّ', key: 'الانصاري', why: 'alef with hamza inside a word' },
  { input: 'أَحْمَد', key: 'احمد', why: 'initial alef with hamza' },
  { input: 'إِبْرَاهِيم', key: 'ابراهيم', why: 'alef with hamza below' },
  { input: 'آدَم', key: 'ادم', why: 'alef with madda' },
  { input: 'ٱلرَّحْمَن', key: 'الرحمن', why: 'wasla alef' },
  { input: 'مُوسَى', key: 'موسي', why: 'alef maqsura' },
  { input: 'عِيسَى', key: 'عيسي', why: 'alef maqsura after a haraka' },
  { input: 'حَدِيثَة', key: 'حديثه', why: 'ta marbuta' },
  { input: 'جَنَّة', key: 'جنه', why: 'ta marbuta with shadda' },
  { input: 'مُؤْمِن', key: 'مومن', why: 'hamza on waw' },
  { input: 'عَائِشَة', key: 'عايشه', why: 'hamza on ya' },
  { input: 'مَسْؤُول', key: 'مسوول', why: 'doubled waw from hamza seat' },
  { input: 'عَبْدُاللَّهِ', key: 'عبدالله', why: 'no space after عبد' },
  { input: 'اللَّهُـ', key: 'الله', why: 'tatweel at the end' },
  { input: 'مُحَمَّـــد', key: 'محمد', why: 'tatweel inside a word' },
  { input: 'حَدَّثَنَا،', key: 'حدثنا', why: 'Arabic comma' },
  { input: '"قَالَ"', key: 'قال', why: 'Latin quotes' },
  { input: 'قَالَ: «إِنَّمَا»', key: 'قال انما', why: 'colon and guillemets' },
  { input: '  مُحَمَّدٌ   بْنُ   عَبْدِ اللَّهِ  ', key: 'محمد بن عبد الله', why: 'mixed whitespace' },
  { input: 'رَضِيَ اللَّهُ عَنْهُ', key: '', why: 'honorific on its own' },
  { input: 'أَنَسٌ رَضِيَ اللَّهُ عَنْهُ', key: 'انس', why: 'honorific suffix dropped' },
  { input: 'أَنَسٍ رَضِىَ اللَّهُ عَنْه', key: 'انس', why: 'رضى spelling variant' },
  { input: 'أَبُو هُرَيْرَةَ رَحِمَهُ اللَّهُ', key: 'ابو هريره', why: 'mercy formula dropped' },
  { input: 'وَحَدَّثَنَا مُسَدَّدٌ', key: 'حدثنا مسدد', why: 'leading waw on a term' },
  { input: 'فَقَالَ سُفْيَانُ', key: 'قال سفيان', why: 'leading fa on a filler' },
  { input: 'الزُّهْرِيُّ عَنْ سَالِمٍ', key: 'الزهري عن سالم', why: 'link particle kept' },
];

describe('stripDiacritics', () => {
  it('removes harakat and tatweel but leaves letters and digits', () => {
    expect(stripDiacritics('مُحَمَّدٌ ـ 123')).toBe('محمد  123');
  });

  it('leaves a diacritic-free string untouched', () => {
    expect(stripDiacritics('محمد بن عبد الله')).toBe('محمد بن عبد الله');
  });
});

describe('normalizeAlif / normalizeYa / normalizeTaMarbuta / normalizeHamza', () => {
  it('unifies every alef form to bare alef', () => {
    expect(normalizeAlif('أإآٱا')).toBe('ااااا');
  });

  it('maps alef maqsura to ya and nothing else', () => {
    expect(normalizeYa('موسى يس')).toBe('موسي يس');
  });

  it('maps ta marbuta to ha', () => {
    expect(normalizeTaMarbuta('حديثة ه')).toBe('حديثه ه');
  });

  it('moves hamza seats onto their carriers', () => {
    // Single-step function: ta marbuta is normalizeTaMarbuta's job, not this one.
    // Escapes keep the expected value unambiguous (Arabic looks identical at a glance).
    expect(normalizeHamza('مؤمن عائشة شيء')).toBe('مومن عاي\u0634\u0629 \u0634\u064a');
  });

  it('is idempotent for each single-step function', () => {
    for (const value of REAL_STRINGS) {
      expect(normalizeYa(normalizeYa(value))).toBe(normalizeYa(value));
      expect(normalizeTaMarbuta(normalizeTaMarbuta(value))).toBe(normalizeTaMarbuta(value));
      expect(normalizeHamza(normalizeHamza(value))).toBe(normalizeHamza(value));
    }
  });
});

describe('normalizeNameKey — fixture table', () => {
  it.each(CASES)('$why: $input', ({ input, key }) => {
    expect(normalizeNameKey(input)).toBe(key);
  });

  it('covers at least 25 cases', () => {
    expect(CASES.length).toBeGreaterThanOrEqual(25);
  });
});

describe('normalizeMatnKey', () => {
  it('keeps every word and digit and drops orthographic variance', () => {
    expect(normalizeMatnKey('إِنَّمَا الأَعْمَالُ بِالنِّيَّاتِ ٢')).toBe(
      'انما الاعمال بالنيات ٢',
    );
  });

  it('does not remove the definite article or honour words (no stemming)', () => {
    expect(normalizeMatnKey('الكتاب')).toBe('الكتاب');
    expect(normalizeMatnKey('رحمة')).toBe('رحمه');
  });

  it('keeps قال and the honour formula, which nameKey strips', () => {
    expect(normalizeMatnKey('قَالَ رَسُولُ اللَّهِ صَلَّى اللَّهُ عَلَيْهِ وَسَلَّمَ')).toBe(
      'قال رسول الله صلي الله عليه وسلم',
    );
  });
});

describe('key properties', () => {
  it('never leaves a haraka (U+064B..U+0652) or tatweel in a key', () => {
    for (const value of [...REAL_STRINGS, ...CASES.map((entry) => entry.input)]) {
      for (const key of [normalizeNameKey(value), normalizeMatnKey(value)]) {
        expect(key).not.toMatch(/[\u064b-\u0652\u0640]/);
      }
    }
  });

  it('is idempotent on real strings', () => {
    for (const value of REAL_STRINGS) {
      expect(normalizeNameKey(normalizeNameKey(value))).toBe(normalizeNameKey(value));
      expect(normalizeMatnKey(normalizeMatnKey(value))).toBe(normalizeMatnKey(value));
    }
  });

  it('is idempotent on 1,000 strings sampled from the raw edition when present', () => {
    const rawPath = resolve(import.meta.dirname, '../../../data/raw/bukhari.json');
    if (!existsSync(rawPath)) {
      // data/raw/ is gitignored: CI runs the in-repo fixtures instead.
      expect(REAL_STRINGS.length).toBeGreaterThanOrEqual(8);
      return;
    }
    const parsed = JSON.parse(readFileSync(rawPath, 'utf8')) as {
      records: Array<{ arabicText: string }>;
    };
    const step = Math.max(1, Math.floor(parsed.records.length / 1000));
    const sample = parsed.records.filter((_, index) => index % step === 0).slice(0, 1000);
    expect(sample.length).toBe(1000);
    for (const record of sample) {
      const nameKey = normalizeNameKey(record.arabicText);
      const matnKey = normalizeMatnKey(record.arabicText);
      expect(normalizeNameKey(nameKey)).toBe(nameKey);
      expect(normalizeMatnKey(matnKey)).toBe(matnKey);
    }
  });

  it('never collapses two different words into one key', () => {
    const pairs: Array<[string, string]> = [
      ['كتاب', 'كاتب'],
      ['علم', 'قلم'],
      ['سالم', 'مسلم'],
      ['حرب', 'حزب'],
      ['نصر', 'نضر'],
      ['ثابت', 'بابت'],
    ];
    for (const [left, right] of pairs) {
      expect(normalizeNameKey(left)).not.toBe(normalizeNameKey(right));
      expect(normalizeMatnKey(left)).not.toBe(normalizeMatnKey(right));
    }
  });

  it('is pure: 1,000 repeats give one value', () => {
    const input = REAL_STRINGS[0] as string;
    const first = normalizeNameKey(input);
    for (let index = 0; index < 1000; index += 1) {
      expect(normalizeNameKey(input)).toBe(first);
    }
  });

  it('never mutates the display text it is given', () => {
    const input = REAL_STRINGS[2] as string;
    const copy = `${input}`;
    normalizeNameKey(input);
    normalizeMatnKey(input);
    expect(input).toBe(copy);
    expect(input).toContain('صَلَّى اللَّهُ عَلَيْهِ وَسَلَّمَ');
  });
});

describe('collapseWhitespace', () => {
  it('collapses runs of whitespace and trims', () => {
    expect(collapseWhitespace('  أ  ب\nج ')).toBe('أ ب ج');
  });
});
