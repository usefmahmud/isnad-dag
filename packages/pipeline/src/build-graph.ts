import { pathToFileURL } from 'node:url';

import {
  type ChainRecord,
  compilerNodeId,
  type GraphEdge,
  type GraphEdgeKind,
  type GraphNode,
  type GraphResponse,
  GraphResponseSchema,
  type MatnSummary,
  type NarratorEntry,
  PROPHET_NODE_ID,
  type SplitResult,
} from '@isnad/shared';

import { readJson, readJsonl, writeJson } from './lib/io';
import { paths } from './lib/paths';
import { type ResolvedChain, resolveChains } from './narrators';

/**
 * Phase 1, stage 5 — collapse the chains of a matn cluster into a DAG.
 *
 * Direction follows docs/definitions.md: the Prophet ﷺ is the root at the top,
 * edges run downwards through time, and the compiler is the terminal node. For
 * one chain (ordered shaykh → … → Companion) the edges are therefore emitted in
 * reverse: prophet → Companion → … → shaykh → Bukhari.
 *
 * The same narrator is one node however many paths cross him. If the result has
 * a cycle, the cause is a resolution error, not history: the stage throws with
 * the offending nodes named instead of writing a broken graph.
 */

export class GraphCycleError extends Error {
  constructor(
    readonly clusterId: number,
    readonly cycle: string[],
  ) {
    super(
      `cluster ${clusterId}: the graph has a cycle (${cycle.join(' → ')}). ` +
        'A cycle here almost always means two different men were resolved to one narrator key — ' +
        'fix data/curated/narrators.json rather than the layout.',
    );
    this.name = 'GraphCycleError';
  }
}

export interface GraphBundle {
  graphs: GraphResponse[];
  matns: MatnSummary[];
}

export interface ClusterInput {
  clusterId: number;
  title: string;
  companion: string;
  chains: ResolvedChain[];
}

const PROPHET_LABEL = 'النبي ﷺ';

function findCycle(nodeIds: readonly string[], edges: readonly GraphEdge[]): string[] | null {
  const adjacency = new Map<string, string[]>();
  for (const id of nodeIds) adjacency.set(id, []);
  for (const edge of edges) adjacency.get(edge.from)?.push(edge.to);

  const state = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];

  const visit = (node: string): string[] | null => {
    state.set(node, 1);
    stack.push(node);
    for (const next of adjacency.get(node) ?? []) {
      const seen = state.get(next) ?? 0;
      if (seen === 1) {
        return [...stack.slice(stack.indexOf(next)), next];
      }
      if (seen === 0) {
        const found = visit(next);
        if (found) return found;
      }
    }
    stack.pop();
    state.set(node, 2);
    return null;
  };

  for (const id of nodeIds) {
    if ((state.get(id) ?? 0) === 0) {
      const found = visit(id);
      if (found) return found;
    }
  }
  return null;
}

/** Throws `GraphCycleError` when the graph is not a DAG. */
export function assertAcyclic(
  clusterId: number,
  nodes: readonly GraphNode[],
  edges: readonly GraphEdge[],
): void {
  const cycle = findCycle(
    nodes.map((node) => node.id),
    edges,
  );
  if (cycle) throw new GraphCycleError(clusterId, cycle);
}

function addEdge(edges: Map<string, GraphEdge>, edge: GraphEdge): void {
  const key = `${edge.from}->${edge.to}`;
  const existing = edges.get(key);
  if (!existing) {
    edges.set(key, { ...edge, hadithIds: [...edge.hadithIds], terms: [...edge.terms] });
    return;
  }

  const kind: GraphEdgeKind =
    existing.kind === 'muallaq' || edge.kind === 'muallaq'
      ? 'muallaq'
      : existing.kind === 'mursal' || edge.kind === 'mursal'
        ? 'mursal'
        : 'connected';

  edges.set(key, {
    from: existing.from,
    to: existing.to,
    hadithIds: [...new Set([...existing.hadithIds, ...edge.hadithIds])],
    terms: [...new Set([...existing.terms, ...edge.terms])],
    kind,
    confidence: Math.min(existing.confidence, edge.confidence),
  });
}

export function buildClusterGraph(
  cluster: ClusterInput,
  book: 'bukhari' | 'muslim',
  narrators: ReadonlyMap<string, NarratorEntry>,
): GraphResponse {
  const nodes = new Map<string, GraphNode>();
  const edges = new Map<string, GraphEdge>();
  const compiler = compilerNodeId(book);

  const addNode = (node: GraphNode): void => {
    const existing = nodes.get(node.id);
    if (!existing) {
      nodes.set(node.id, node);
      return;
    }
    if (node.needsReview === true) nodes.set(node.id, { ...existing, needsReview: true });
  };

  addNode({ id: PROPHET_NODE_ID, label: PROPHET_LABEL });
  addNode({ id: compiler, label: book === 'bukhari' ? 'البخاري' : 'مسلم' });

  for (const chain of cluster.chains) {
    // closest to the Prophet first, so edges flow root → … → compiler
    const ordered = [...chain.links].reverse();

    for (const link of ordered) {
      const entry = narrators.get(link.narratorKey);
      if (!entry) {
        throw new Error(
          `cluster ${cluster.clusterId}: narrator «${link.rawName}» resolved to ` +
            `unknown key ${link.narratorKey}`,
        );
      }
      addNode({
        id: `n:${entry.narratorKey}`,
        label: entry.canonicalName,
        tabaqa: entry.tabaqa,
        isCompanion: entry.isCompanion,
        needsReview: entry.needsReview || link.needsReview ? true : undefined,
      });
    }

    let previous = PROPHET_NODE_ID;
    for (const [index, link] of ordered.entries()) {
      const id = `n:${link.narratorKey}`;
      // A mursal chain has no Companion: its first edge leaves the Prophet for a
      // Successor, and that is the edge marked mursal. Mu'allaq is marked on the
      // chain's last edge below, not here.
      const kind: GraphEdgeKind =
        chain.kind === 'mursal' && index === 0 ? 'mursal' : 'connected';

      addEdge(edges, {
        from: previous,
        to: id,
        hadithIds: [chain.refNumber],
        terms: link.transmissionTerm ? [link.transmissionTerm] : [],
        kind,
        confidence: chain.confidence,
      });
      previous = id;
    }

    // The compiler's link is the hanging one when the isnad starts without a
    // sama' term — «قال مالك …» hangs off Bukhari, so the edge is dashed.
    addEdge(edges, {
      from: previous,
      to: compiler,
      hadithIds: [chain.refNumber],
      terms: [],
      kind: chain.kind === 'muallaq' ? 'muallaq' : 'connected',
      confidence: chain.confidence,
    });
  }

  // A narrator every route passes through is the madar of the cluster. With the
  // Prophet at the top, the routes of one cluster are identical above the pivot
  // and branch below it, so the pivot shows up as out-degree ≥ 2 (in-degree
  // would be hidden by edge merging: the four «prophet → أبو هريرة» edges of
  // cluster 3 collapse into one).
  const outDegree = new Map<string, number>();
  for (const edge of edges.values()) {
    outDegree.set(edge.from, (outDegree.get(edge.from) ?? 0) + 1);
  }
  for (const [id, degree] of outDegree) {
    if (degree < 2 || id === PROPHET_NODE_ID) continue;
    const node = nodes.get(id);
    if (node) nodes.set(id, { ...node, isMadar: true });
  }

  const graph = GraphResponseSchema.parse({
    clusterId: cluster.clusterId,
    title: cluster.title,
    nodes: [...nodes.values()],
    edges: [...edges.values()],
  });

  assertAcyclic(graph.clusterId, graph.nodes, graph.edges);
  return graph;
}

export interface BuildGraphOptions {
  /** JSONL of chains (unresolved; the narrator table is applied here). */
  inputPath?: string;
  narratorsPath?: string;
  slicePath?: string;
  splitPath?: string;
  outputPath?: string;
  matnsPath?: string;
}

export async function buildGraph(options: BuildGraphOptions = {}): Promise<GraphBundle> {
  const chains = await readJsonl<ChainRecord>(options.inputPath ?? paths.chains);
  const table = await readJson<{ narrators: NarratorEntry[] }>(
    options.narratorsPath ?? paths.narratorsIn,
  );
  const resolved = resolveChains(chains, table);
  const narrators = new Map(table.narrators.map((entry) => [entry.narratorKey, entry]));

  const slice = await readJson<{
    records: Array<{
      clusterId: number;
      clusterTitle: string;
      companion: string;
      refNumber: number;
    }>;
  }>(options.slicePath ?? paths.sliceOut);
  const split = await readJsonl<SplitResult>(options.splitPath ?? paths.split);

  const clusters = new Map<number, ClusterInput>();
  const hadithNumbers = new Map<number, string[]>();
  const previews = new Map<number, string>();

  for (const record of slice.records) {
    if (!clusters.has(record.clusterId)) {
      clusters.set(record.clusterId, {
        clusterId: record.clusterId,
        title: record.clusterTitle,
        companion: record.companion,
        chains: [],
      });
    }
    hadithNumbers.set(record.clusterId, [
      ...(hadithNumbers.get(record.clusterId) ?? []),
      String(record.refNumber),
    ]);
    if (!previews.has(record.clusterId)) {
      const row = split.find((candidate) => candidate.refNumber === record.refNumber);
      if (row) previews.set(record.clusterId, `${row.matnText.slice(0, 180)}…`);
    }
  }

  for (const chain of resolved) {
    if (chain.clusterId === null) {
      throw new Error(
        `chain for ref ${chain.refNumber} has no cluster — build-graph runs on the M1 slice, ` +
          'where every chain comes from a hand-curated cluster',
      );
    }
    const cluster = clusters.get(chain.clusterId);
    if (!cluster) throw new Error(`chain for ref ${chain.refNumber} has no cluster`);
    cluster.chains.push(chain);
  }

  const graphs: GraphResponse[] = [];
  const matns: MatnSummary[] = [];

  for (const cluster of [...clusters.values()].sort((a, b) => a.clusterId - b.clusterId)) {
    const numbers = hadithNumbers.get(cluster.clusterId) ?? [];
    graphs.push(buildClusterGraph(cluster, 'bukhari', narrators));
    matns.push({
      clusterId: cluster.clusterId,
      title: cluster.title,
      preview: previews.get(cluster.clusterId) ?? '',
      book: 'bukhari',
      hadithNumbers: numbers,
      pathsCount: cluster.chains.length,
    });
  }

  await writeJson(options.outputPath ?? paths.graphs, { graphs });
  await writeJson(options.matnsPath ?? paths.matns, matns);

  return { graphs, matns };
}

async function main(): Promise<void> {
  const { graphs, matns } = await buildGraph();
  const edgeCount = graphs.reduce((total, graph) => total + graph.edges.length, 0);
  const nodeCount = graphs.reduce((total, graph) => total + graph.nodes.length, 0);
  const madars = graphs.flatMap((graph) =>
    graph.nodes.filter((node) => node.isMadar).map((node) => `${graph.clusterId}:${node.label}`),
  );

  console.log(
    `build-graph: ${graphs.length} clusters, ${nodeCount} nodes, ${edgeCount} edges ` +
      `(${matns.length} matn rows, ${madars.length} madar nodes)`,
  );
  for (const madar of madars) console.log(`  madar ${madar}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
