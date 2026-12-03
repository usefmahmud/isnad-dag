import { describe, expect, it } from 'vitest';

import {
  type ChainPath,
  type MatnInput,
  DEFAULT_CLUSTER_PARAMS,
  assembleClusters,
  clusterDigest,
} from './assemble';

/**
 * Real Bukhari matns (tashkeel intact). Rules that pass on hand-written clean
 * strings and fail on the vocalised text are the failure this project keeps
 * paying for, so the fixtures are printed text and the edits are the edits the
 * print actually makes.
 */
const NIYYA =
  'إِنَّمَا الأَعْمَالُ بِالنِّيَّاتِ وَإِنَّمَا لِكُلِّ امْرِئٍ مَا نَوَى فَمَنْ كَانَتْ هِجْرَتُهُ إِلَى دُنْيَا يُصِيبُهَا أَوْ إِلَى امْرَأَةٍ يَنْكِحُهَا فَهِجْرَتُهُ إِلَى مَا هَاجَرَ إِلَيْهِ';

/** The same matn with one word replaced: a reading variant, not a copy. */
const NIYYA_ONE_WORD = NIYYA.replace('دُنْيَا', 'دُنْيَاهُ');

/** The same matn with a clause dropped: materially shorter, still a variant. */
const NIYYA_SHORT = NIYYA.slice(0, NIYYA.indexOf('فَمَنْ'));

const SALAT = 'كَانَ النَّبِيُّ صَلَّى اللَّهُ عَلَيْهِ وَسَلَّمَ إِذَا أَوَى إِلَى فِرَاشِهِ قَالَ بِاسْمِكَ اللَّهُمَّ أَمُوتُ وَأَحْيَا';

function record(hadithId: string, matnText: string, book: 'bukhari' | 'muslim' = 'bukhari'): MatnInput {
  const [bookPart, label] = hadithId.split(':');
  return {
    hadithId,
    book: (bookPart as 'bukhari' | 'muslim') ?? book,
    refNumber: Number.parseInt(label ?? '1', 10),
    matnText,
  };
}

function chains(entries: Array<[string, number, string]>): Map<string, ChainPath[]> {
  const map = new Map<string, ChainPath[]>();
  for (const [hadithId, branchIndex, sequenceKey] of entries) {
    const list = map.get(hadithId) ?? [];
    list.push({ hadithId, branchIndex, sequenceKey });
    map.set(hadithId, list);
  }
  return map;
}

describe('assembleClusters — identical matns', () => {
  it('puts every record with the same normalised key in one cluster', () => {
    const records = [
      record('bukhari:1', NIYYA),
      record('muslim:1907', NIYYA),
      record('bukhari:54', NIYYA),
      record('bukhari:2', SALAT),
    ];
    const { clusters } = assembleClusters(records, new Map());
    const group = clusters.find((cluster) => cluster.memberCount === 3);
    expect(group).toBeDefined();
    expect(group?.level).toBe('identical');
    expect(group?.members.map((member) => member.hadithId).sort()).toEqual([
      'bukhari:1',
      'bukhari:54',
      'muslim:1907',
    ]);
    expect(group?.bookCount).toBe(2);
    expect(group?.books).toEqual(['bukhari', 'muslim']);
  });

  it('keeps the printed matn as the representative, never the key', () => {
    const { clusters } = assembleClusters([record('bukhari:1', NIYYA), record('bukhari:2', NIYYA)], new Map());
    const cluster = clusters[0];
    expect(cluster?.matn).toBe(NIYYA);
    expect(cluster?.matn).not.toBe(cluster?.matnKey);
    expect(cluster?.matnKey).not.toMatch(/[\u064b-\u0652]/);
  });

  it('counts distinct reference labels, not distinct integers (D2)', () => {
    const records = [record('bukhari:402', NIYYA), record('bukhari:402.2', NIYYA)];
    const { clusters } = assembleClusters(records, new Map());
    const cluster = clusters[0];
    expect(cluster?.members.map((member) => member.refLabel)).toEqual(['402', '402.2']);
    expect(cluster?.numberCount).toBe(2);
    expect(cluster?.memberCount).toBe(2);
  });
});

describe('assembleClusters — near and variant', () => {
  it('keeps a one-word variant in the same cluster and labels it by the statistic', () => {
    const records = [record('bukhari:1', NIYYA), record('muslim:1907', NIYYA_ONE_WORD)];
    const { clusters } = assembleClusters(records, new Map());
    expect(clusters.length).toBe(1);
    const cluster = clusters[0];
    expect(cluster?.level).not.toBe('identical');
    expect(cluster?.minJaccard).toBeGreaterThanOrEqual(DEFAULT_CLUSTER_PARAMS.minJaccard);
    expect(cluster?.minJaccard).toBeLessThan(1);
  });

  it('joins a matn that lost only its last words, and keeps a lost clause apart', () => {
    const trimmed = NIYYA.split(' ').slice(0, -3).join(' ');
    const joined = assembleClusters([record('bukhari:1', NIYYA), record('bukhari:2', trimmed)], new Map());
    expect(joined.clusters.length).toBe(1);

    // NIYYA_SHORT drops «فمن كانت هجرته…», a third of the shingles: Jaccard falls
    // under 0.75, so the pair stays split. That is the published threshold doing
    // its job, not a miss — the report says so instead of tuning the number.
    const split = assembleClusters([record('bukhari:1', NIYYA), record('bukhari:2', NIYYA_SHORT)], new Map());
    expect(split.clusters.length).toBe(2);
    expect(split.clusters.every((cluster) => cluster.memberCount === 1)).toBe(true);
  });

  it('leaves two different matns in two clusters', () => {
    const { clusters } = assembleClusters([record('bukhari:1', NIYYA), record('bukhari:2', SALAT)], new Map());
    expect(clusters.length).toBe(2);
    expect(clusters.every((cluster) => cluster.level === 'identical')).toBe(true);
  });

  it('files a cluster under `identical` only when every member shares one key', () => {
    const records = [
      record('bukhari:1', NIYYA),
      record('bukhari:2', NIYYA),
      record('bukhari:3', NIYYA_ONE_WORD),
    ];
    const { clusters } = assembleClusters(records, new Map());
    expect(clusters.length).toBe(1);
    expect(clusters[0]?.level).not.toBe('identical');
    expect(['near', 'variant']).toContain(clusters[0]?.level);
  });
});

describe('assembleClusters — short matns', () => {
  it('gives a matn too short to fingerprint its own cluster', () => {
    const records = [record('bukhari:1', 'قَالَ لَا'), record('bukhari:2', 'قَالَ لَا'), record('bukhari:3', NIYYA)];
    const { clusters, stats } = assembleClusters(records, new Map());
    // The two «قَالَ لَا» records are identical and share a cluster; the long one
    // is not dragged in by a two-token overlap.
    expect(clusters.length).toBe(2);
    expect(stats.records).toBe(3);
    expect(clusters.some((cluster) => cluster.memberCount === 2)).toBe(true);
  });
});

describe('assembleClusters — path count (DEF-06)', () => {
  it('counts distinct narrator sequences once however many records print them', () => {
    const records = [
      record('bukhari:1', NIYYA),
      record('muslim:1907', NIYYA),
      record('bukhari:54', NIYYA),
    ];
    const chainMap = chains([
      ['bukhari:1', 0, 'عمر>علقمة>محمد'],
      ['muslim:1907', 0, 'عمر>علقمة>محمد'],
      ['bukhari:54', 0, 'يحيى>عمر>علقمة>محمد'],
      ['bukhari:54', 1, 'قتيبة>عمر>علقمة>محمد'],
    ]);
    const { clusters } = assembleClusters(records, chainMap);
    const cluster = clusters[0];
    expect(cluster?.pathCount).toBe(3);
    expect(cluster?.paths).toContain('bukhari:1#0');
    expect(cluster?.paths).toContain('bukhari:54#1');
  });

  it('counts a member with no chain row as zero paths, not as a dropped member', () => {
    const { clusters } = assembleClusters([record('bukhari:1', NIYYA)], new Map());
    expect(clusters[0]?.pathCount).toBe(0);
    expect(clusters[0]?.memberCount).toBe(1);
  });
});

describe('assembleClusters — determinism and ids', () => {
  it('produces a byte-identical partition on a rerun', () => {
    const records = [
      record('bukhari:1', NIYYA),
      record('bukhari:2', NIYYA_ONE_WORD),
      record('muslim:1907', NIYYA),
      record('muslim:8', SALAT),
    ];
    const first = assembleClusters(records, new Map());
    const second = assembleClusters(records, new Map());
    expect(clusterDigest(first.clusters)).toBe(clusterDigest(second.clusters));
    expect(second.clusters.map((cluster) => cluster.clusterId)).toEqual([1, 2]);
  });

  it('numbers clusters by the representative reference, bukhari first', () => {
    const records = [record('muslim:8', SALAT), record('bukhari:9', NIYYA)];
    const { clusters } = assembleClusters(records, new Map());
    expect(clusters[0]?.members[0]?.book).toBe('bukhari');
    expect(clusters[1]?.members[0]?.book).toBe('muslim');
  });

  it('uses the most frequent exact form as the representative', () => {
    const records = [
      record('bukhari:1', NIYYA),
      record('bukhari:2', NIYYA_ONE_WORD),
      record('bukhari:3', NIYYA_ONE_WORD),
    ];
    const { clusters } = assembleClusters(records, new Map());
    expect(clusters[0]?.matn).toBe(NIYYA_ONE_WORD);
  });
});
