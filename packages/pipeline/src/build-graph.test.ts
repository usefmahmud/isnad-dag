import { type ChainKind, type ChainRecord, type NarratorEntry } from '@isnad/shared';
import { describe, expect, it } from 'vitest';

import { buildClusterGraph, GraphCycleError, type ClusterInput } from './build-graph';
import { resolveChains, type ResolvedChain } from './narrators';

const table: NarratorEntry[] = [
  { narratorKey: 'anas', canonicalName: 'أنس بن مالك', isCompanion: true, tabaqa: 1, needsReview: false, rawNames: ['أنس'], note: '' },
  { narratorKey: 'umar', canonicalName: 'عمر بن الخطاب', isCompanion: true, tabaqa: 1, needsReview: false, rawNames: ['عمر'], note: '' },
  { narratorKey: 'madar', canonicalName: 'محمد بن إبراهيم', isCompanion: false, tabaqa: 3, needsReview: false, rawNames: ['محمد'], note: '' },
  { narratorKey: 'a', canonicalName: 'سفيان', isCompanion: false, tabaqa: 8, needsReview: false, rawNames: ['سفيان'], note: '' },
  { narratorKey: 'b', canonicalName: 'شعبة', isCompanion: false, tabaqa: 7, needsReview: false, rawNames: ['شعبة'], note: '' },
  { narratorKey: 'muallaq_man', canonicalName: 'مالك', isCompanion: false, tabaqa: 7, needsReview: false, rawNames: ['مالك'], note: '' },
  { narratorKey: 'tabii', canonicalName: 'سعيد بن المسيب', isCompanion: false, tabaqa: 2, needsReview: true, rawNames: ['سعيد'], note: '' },
];

const narrators = new Map(table.map((entry) => [entry.narratorKey, entry]));

function chain(
  refNumber: number,
  kind: ChainKind,
  keys: string[],
  confidence = 1,
): ResolvedChain {
  return {
    hadithId: `bukhari:${refNumber}`,
    book: 'bukhari',
    refNumber,
    clusterId: 1,
    kind,
    links: keys.map((key, position) => ({
      position,
      rawName: key,
      transmissionTerm: position === 0 ? 'حدثنا' : 'عن',
      needsReview: false,
      narratorKey: key,
    })),
    confidence,
    needsReview: false,
    notes: [],
    origin: 'rules',
    groupId: `bukhari:${refNumber}`,
    branchIndex: 0,
    branchCount: 1,
  };
}

function graphOf(chains: ResolvedChain[]) {
  const cluster: ClusterInput = { clusterId: 1, title: 'متن', companion: 'أنس', chains };
  return buildClusterGraph(cluster, 'bukhari', narrators);
}

describe('buildClusterGraph', () => {
  it('puts the Prophet at the root and the compiler at the end', () => {
    const graph = graphOf([chain(1, 'main', ['a', 'umar'])]);

    expect(graph.nodes[0]?.id).toBe('root:prophet');
    expect(graph.edges[0]).toMatchObject({ from: 'root:prophet', to: 'n:umar' });
    expect(graph.edges.at(-1)).toMatchObject({ to: 'src:bukhari' });
  });

  it('keeps one node per narrator and merges the repeated edge', () => {
    const graph = graphOf([chain(1, 'main', ['a', 'anas']), chain(2, 'main', ['a', 'anas'])]);
    const ids = graph.nodes.map((node) => node.id);

    expect(ids.filter((id) => id === 'n:anas')).toHaveLength(1);
    expect(ids.filter((id) => id === 'n:a')).toHaveLength(1);

    const merged = graph.edges.find((edge) => edge.from === 'n:anas' && edge.to === 'n:a');
    expect(merged?.hadithIds).toEqual([1, 2]);
  });

  it('marks the narrator every path crosses as the madar', () => {
    const graph = graphOf([
      chain(1, 'main', ['a', 'madar', 'anas']),
      chain(2, 'main', ['b', 'madar', 'anas']),
    ]);

    expect(graph.nodes.find((node) => node.id === 'n:madar')?.isMadar).toBe(true);
    expect(graph.nodes.find((node) => node.id === 'n:a')?.isMadar).toBeUndefined();
  });

  it('marks only the compiler edge of a muallaq chain', () => {
    const graph = graphOf([chain(41, 'muallaq', ['muallaq_man', 'a', 'anas'])]);
    const dashed = graph.edges.filter((edge) => edge.kind === 'muallaq');

    expect(dashed).toHaveLength(1);
    expect(dashed[0]).toMatchObject({ from: 'n:muallaq_man', to: 'src:bukhari' });
  });

  it('marks the Prophet edge of a mursal chain', () => {
    const graph = graphOf([chain(9, 'mursal', ['a', 'tabii'])]);
    const mursal = graph.edges.filter((edge) => edge.kind === 'mursal');

    expect(mursal).toHaveLength(1);
    expect(mursal[0]).toMatchObject({ from: 'root:prophet', to: 'n:tabii' });
  });

  it('carries needsReview from the narrator table onto the node', () => {
    const graph = graphOf([chain(9, 'mursal', ['a', 'tabii'])]);

    expect(graph.nodes.find((node) => node.id === 'n:tabii')?.needsReview).toBe(true);
  });

  it('rejects a chain whose narrator was never resolved', () => {
    expect(() => graphOf([chain(1, 'main', ['ghost'])])).toThrow(/unknown key ghost/);
  });
});

describe('cycle detection', () => {
  it('throws GraphCycleError with the offending nodes in the message', () => {
    const cyclic: ResolvedChain[] = [
      chain(1, 'main', ['a', 'b']),
      chain(2, 'main', ['b', 'a']),
    ];

    // Both chains produce prophet → a → b → compiler and prophet → b → a →
    // compiler, which is a cycle. buildClusterGraph must refuse it.
    let error: unknown;
    try {
      graphOf(cyclic);
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(GraphCycleError);
    expect((error as GraphCycleError).message).toContain('cycle');
    expect((error as GraphCycleError).clusterId).toBe(1);
  });
});

describe('resolveChains', () => {
  it('turns a chain that ends below the Companion into a mursal chain', () => {
    const raw: ChainRecord = {
      hadithId: 'bukhari:9',
      book: 'bukhari',
      refNumber: 9,
      clusterId: 1,
      kind: 'main',
      links: [
        { position: 0, rawName: 'سفيان', transmissionTerm: 'حدثنا', needsReview: false },
        { position: 1, rawName: 'سعيد', transmissionTerm: 'عن', needsReview: false },
      ],
      confidence: 1,
      needsReview: false,
      notes: [],
      origin: 'rules',
      groupId: 'bukhari:9',
      branchIndex: 0,
      branchCount: 1,
    };

    const [resolved] = resolveChains([raw], { narrators: table });

    expect(resolved?.kind).toBe('mursal');
    expect(resolved?.links[1]?.narratorKey).toBe('tabii');
  });

  it('fails loudly when a raw name has no narrator entry', () => {
    const raw: ChainRecord = {
      hadithId: 'bukhari:9',
      book: 'bukhari',
      refNumber: 9,
      clusterId: 1,
      kind: 'main',
      links: [{ position: 0, rawName: 'مجهول', transmissionTerm: null, needsReview: false }],
      confidence: 1,
      needsReview: false,
      notes: [],
      origin: 'rules',
      groupId: 'bukhari:9',
      branchIndex: 0,
      branchCount: 1,
    };

    expect(() => resolveChains([raw], { narrators: table })).toThrow(/has no narrator entry/);
  });
});
