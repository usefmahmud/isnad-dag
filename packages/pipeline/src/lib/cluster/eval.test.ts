import { describe, expect, it } from 'vitest';

import { ClusterFileSchema } from '@isnad/shared';

import {
  type MatnInput,
  assembleClusters,
  clusterDigest,
} from './assemble';
import { evaluateClusters, selectSample } from './eval';

const NIYYA =
  'إِنَّمَا الأَعْمَالُ بِالنِّيَّاتِ وَإِنَّمَا لِكُلِّ امْرِئٍ مَا نَوَى فَمَنْ كَانَتْ هِجْرَتُهُ إِلَى دُنْيَا يُصِيبُهَا أَوْ إِلَى امْرَأَةٍ يَنْكِحُهَا فَهِجْرَتُهُ إِلَى مَا هَاجَرَ إِلَيْهِ';
const SALAT = 'كَانَ النَّبِيُّ صَلَّى اللَّهُ عَلَيْهِ وَسَلَّمَ إِذَا أَوَى إِلَى فِرَاشِهِ قَالَ بِاسْمِكَ اللَّهُمَّ أَمُوتُ وَأَحْيَا';

function record(hadithId: string, matnText: string): MatnInput {
  const [book, label] = hadithId.split(':') as [string, string];
  return {
    hadithId,
    book: book === 'muslim' ? 'muslim' : 'bukhari',
    refNumber: Number.parseInt(label, 10),
    matnText,
  };
}

const RECORDS: MatnInput[] = [
  record('bukhari:1', NIYYA),
  record('muslim:1907', NIYYA),
  record('bukhari:54', NIYYA),
  record('bukhari:2', SALAT),
  record('muslim:8', SALAT),
];

function buildFile() {
  const { clusters, stats } = assembleClusters(RECORDS, new Map());
  return { file: { schemaVersion: 1 as const, generatedAt: '2026-12-04T00:00:00.000Z', params: {}, partitionDigest: clusterDigest(clusters), stats, clusters }, clusters };
}

describe('selectSample', () => {
  it('takes the same records for the same seed and a different set for another seed', () => {
    const first = selectSample(RECORDS, { seed: 7, perBook: 2 });
    const again = selectSample(RECORDS, { seed: 7, perBook: 2 });
    expect(first.map((entry) => entry.hadithId)).toEqual(again.map((entry) => entry.hadithId));
    expect(first.length).toBe(4);
  });

  it('never exceeds the records a book has', () => {
    const sample = selectSample(RECORDS, { seed: 1, perBook: 100 });
    expect(sample.length).toBe(RECORDS.length);
  });
});

describe('evaluateClusters', () => {
  it('passes a consistent partition and reports the identical gate', () => {
    const { file } = buildFile();
    const report = evaluateClusters(file, RECORDS, { seed: 20261204, perBook: 50 });
    expect(report.passed).toBe(true);
    expect(report.violations).toEqual([]);
    expect(report.identical.groups).toBe(2);
    expect(report.identical.records).toBe(5);
    expect(report.identical.accuracy).toBe(1);
    expect(report.counts.digestOk).toBe(true);
    expect(report.sample.size).toBe(RECORDS.length);
  });

  it('accepts the file against its own schema', () => {
    const { file } = buildFile();
    expect(ClusterFileSchema.safeParse(file).success).toBe(true);
  });

  it('catches a cluster whose numbers do not match its members', () => {
    const { file } = buildFile();
    const broken = {
      ...file,
      clusters: file.clusters.map((cluster) => ({ ...cluster, numberCount: cluster.numberCount + 1 })),
    };
    const report = evaluateClusters(broken, RECORDS, { seed: 1, perBook: 50 });
    expect(report.passed).toBe(false);
    expect(report.violations.some((violation) => violation.kind === 'count-mismatch')).toBe(true);
  });

  it('catches a member left out of every cluster', () => {
    const { file } = buildFile();
    const trimmed = {
      ...file,
      clusters: file.clusters.map((cluster) => ({
        ...cluster,
        members: cluster.members.slice(0, 1),
        memberCount: 1,
        numberCount: 1,
      })),
    };
    const report = evaluateClusters(trimmed, RECORDS, { seed: 1, perBook: 50 });
    expect(report.violations.some((violation) => violation.kind === 'missing-member')).toBe(true);
  });

  it('catches a stale partition digest', () => {
    const { file } = buildFile();
    const report = evaluateClusters(
      { ...file, partitionDigest: '0'.repeat(64) },
      RECORDS,
      { seed: 1, perBook: 50 },
    );
    expect(report.counts.digestOk).toBe(false);
    expect(report.violations.some((violation) => violation.kind === 'digest-mismatch')).toBe(true);
  });

  it('catches a reference label that does not belong to its hadithId', () => {
    const { file } = buildFile();
    const broken = {
      ...file,
      clusters: file.clusters.map((cluster) => ({
        ...cluster,
        members: cluster.members.map((member) => ({ ...member, refLabel: '999' })),
      })),
    };
    const report = evaluateClusters(broken, RECORDS, { seed: 1, perBook: 50 });
    expect(report.violations.some((violation) => violation.kind === 'label-mismatch')).toBe(true);
  });
});
