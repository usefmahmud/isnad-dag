import { describe, expect, it } from 'vitest';

import {
  bottomHashes,
  charEditRatio,
  hash32,
  jaccard,
  keyTokens,
  shingleHashes,
  tokenJaccard,
} from './similarity';

/** Real Bukhari matn (tashkeel intact) — rules are tested on the text they see. */
const IBNIYYA =
  'إِنَّمَا الأَعْمَالُ بِالنِّيَّاتِ وَإِنَّمَا لِكُلِّ امْرِئٍ مَا نَوَى فَمَنْ كَانَتْ هِجْرَتُهُ إِلَى دُنْيَا يُصِيبُهَا أَوْ إِلَى امْرَأَةٍ يَنْكِحُهَا فَهِجْرَتُهُ إِلَى مَا هَاجَرَ إِلَيْهِ';

describe('hash32', () => {
  it('is stable and platform independent', () => {
    expect(hash32('شعبة')).toBe(hash32('شعبة'));
    expect(hash32('a')).not.toBe(hash32('b'));
  });

  it('stays inside unsigned 32-bit space', () => {
    for (const value of ['', 'ا', IBNIYYA, 'x'.repeat(500)]) {
      const hash = hash32(value);
      expect(Number.isInteger(hash)).toBe(true);
      expect(hash).toBeGreaterThanOrEqual(0);
      expect(hash).toBeLessThan(2 ** 32);
    }
  });
});

describe('shingleHashes', () => {
  const tokens = keyTokens(IBNIYYA);

  it('produces one hash per distinct n-gram, sorted ascending', () => {
    const shingles = shingleHashes(tokens, 3);
    expect(shingles.length).toBe(tokens.length - 2);
    for (let index = 1; index < shingles.length; index += 1) {
      expect(shingles[index] as number).toBeGreaterThan(shingles[index - 1] as number);
    }
  });

  it('returns nothing for a text shorter than the shingle size', () => {
    expect(shingleHashes(['كلمتان'], 3).length).toBe(0);
  });

  it('drops repeated n-grams, so a repeated phrase does not weight the set', () => {
    const repeated = shingleHashes(['ا', 'ب', 'ج', 'ا', 'ب', 'ج'], 3);
    expect(new Set([...repeated]).size).toBe(repeated.length);
    expect(repeated.length).toBe(3);
  });
});

describe('jaccard', () => {
  it('is 1 for equal sets and 0 for disjoint ones', () => {
    const left = shingleHashes(keyTokens(IBNIYYA), 3);
    expect(jaccard(left, left)).toBe(1);
    expect(jaccard(Uint32Array.from([1, 2, 3]), Uint32Array.from([4, 5, 6]))).toBe(0);
  });

  it('counts the shared part exactly on a hand-checkable pair', () => {
    const a = Uint32Array.from([1, 2, 3, 4]);
    const b = Uint32Array.from([3, 4, 5, 6]);
    // shared 2, union 6
    expect(jaccard(a, b)).toBeCloseTo(2 / 6, 10);
  });

  it('reports 1 for two empty sets (both texts carry no shingle)', () => {
    expect(jaccard(new Uint32Array(0), new Uint32Array(0))).toBe(1);
    expect(jaccard(new Uint32Array(0), Uint32Array.from([1]))).toBe(0);
  });
});

describe('bottomHashes', () => {
  it('returns the smallest values of a sorted set, capped by the sketch size', () => {
    // `shingleHashes` is the only producer and it sorts; the sketch relies on it.
    const shingles = Uint32Array.from([1, 3, 5, 7, 9]);
    expect(bottomHashes(shingles, 3)).toEqual([1, 3, 5]);
    expect(bottomHashes(shingles, 10)).toEqual([1, 3, 5, 7, 9]);
  });

  it('shares at least half its hashes for two matns one word apart', () => {
    const base = keyTokens(IBNIYYA);
    const changed = [...base];
    changed[8] = 'دنياه';
    const a = shingleHashes(base, 3);
    const b = shingleHashes(changed, 3);
    const shared = bottomHashes(a, 8).filter((hash) => bottomHashes(b, 8).includes(hash));
    expect(shared.length).toBeGreaterThanOrEqual(4);
    // One changed word out of 24 leaves the pair exactly on the 0.75 floor; the
    // threshold is inclusive, which is why the join test says `>=`.
    expect(jaccard(a, b)).toBeGreaterThanOrEqual(0.75);
  });
});

describe('charEditRatio', () => {
  it('is 0 for equal keys and 1 for a length-doubling edit', () => {
    expect(charEditRatio('محمد', 'محمد')).toBe(0);
    expect(charEditRatio('ا', 'اااااااااااااااااااا', 0.15)).toBeGreaterThan(0.15);
  });

  it('measures one substitution on a long key', () => {
    const left = 'انما الاعمال بالنيات وانما لكل امري ما نوي';
    const right = 'انما الاعمال بالنيات وانما لكل امري ما نوا';
    expect(charEditRatio(left, right)).toBeCloseTo(1 / left.length, 5);
  });

  it('gives up early when the length difference already breaks the ratio', () => {
    const ratio = charEditRatio('كتاب', 'كتاب طويل جدا لا يشبه الاول', 0.15);
    expect(ratio).toBeGreaterThan(0.15);
  });
});

describe('tokenJaccard', () => {
  it('is 1 for the same token set and 0 for disjoint sets', () => {
    const left = new Set(['ا', 'ب']);
    expect(tokenJaccard(left, new Set(['ب', 'ا']))).toBe(1);
    expect(tokenJaccard(left, new Set(['ج']))).toBe(0);
  });

  it('ignores repetition, which is what «shared tokens» means here', () => {
    const left = new Set(['ا', 'ب']);
    expect(tokenJaccard(left, new Set(['ا', 'ب', 'ب', 'ب']))).toBe(1);
  });
});
