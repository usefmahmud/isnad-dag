'use client';

import {
  Background,
  Controls,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import ELK from 'elkjs/lib/elk.bundled.js';
import { useCallback, useEffect, useMemo, useState } from 'react';

import '@xyflow/react/dist/style.css';

import type { GraphResponse } from '@isnad/shared';

/**
 * The DAG view: React Flow for the canvas, ELK's layered algorithm for the
 * layout, direction DOWN so the Prophet ﷺ sits at the top.
 *
 * Everything visual here follows PLAN §7: node colour by tabaqa, a distinct
 * shape for the Companion and for the madar, edge thickness by the number of
 * hadiths it carries, a dashed line for mu'allaq / mursal, and a warning mark on
 * anything still flagged `needsReview`.
 */

interface NarratorData extends Record<string, unknown> {
  label: string;
  role: 'prophet' | 'compiler' | 'narrator';
  tabaqa?: number;
  isCompanion?: boolean;
  isMadar?: boolean;
  needsReview?: boolean;
}

type NarratorNode = Node<NarratorData, 'narrator'>;

const NODE_WIDTH = 196;
const NODE_HEIGHT = 62;

/** One colour per broad tabaqa band; warm = closer to the Prophet ﷺ. */
function palette(tabaqa: number | undefined, role: NarratorData['role']): string {
  if (role === 'prophet') return '#b08d57';
  if (role === 'compiler') return '#64748b';
  if (!tabaqa) return '#64748b';
  if (tabaqa <= 1) return '#b45309';
  if (tabaqa === 2) return '#0f766e';
  if (tabaqa === 3) return '#1d4ed8';
  if (tabaqa <= 5) return '#6d28d9';
  if (tabaqa <= 7) return '#7c3aed';
  return '#475569';
}

function NarratorNodeView({ data }: NodeProps<NarratorNode>) {
  const color = palette(data.tabaqa, data.role);
  const isEndpoint = data.role !== 'narrator';

  return (
    <div
      dir="rtl"
      className={[
        'flex h-full w-full flex-col items-center justify-center gap-0.5 rounded-xl border-2 px-3 text-center leading-tight',
        data.isCompanion ? 'rounded-[1.6rem]' : '',
        data.isMadar ? 'shadow-[0_0_0_4px_rgba(180,83,9,0.18)]' : '',
        data.needsReview ? 'border-dashed' : '',
        isEndpoint ? 'font-semibold' : '',
      ].join(' ')}
      style={{
        borderColor: color,
        background: `color-mix(in srgb, ${color} 12%, var(--node-surface, #fff))`,
        color: 'var(--node-text, #1b1a17)',
      }}
    >
      <Handle type="target" position={Position.Top} className="!h-0 !w-0 !border-0 !bg-transparent" />
      <span className="text-[13px] font-semibold">
        {data.needsReview ? '⚠ ' : ''}
        {data.label}
      </span>
      <span className="text-[10px] opacity-70">
        {data.role === 'prophet'
          ? 'أصل كل الطرق'
          : data.role === 'compiler'
            ? 'المصنّف'
            : [data.isCompanion ? 'صحابي' : null, data.tabaqa ? `طبقة ${data.tabaqa}` : null]
                .filter(Boolean)
                .join(' · ')}
      </span>
      {data.isMadar ? <span className="text-[10px] font-semibold text-amber-700">مدار الحديث</span> : null}
      <Handle type="source" position={Position.Bottom} className="!h-0 !w-0 !border-0 !bg-transparent" />
    </div>
  );
}

const nodeTypes = { narrator: NarratorNodeView };

const elk = new ELK();

interface Selection {
  kind: 'node' | 'edge';
  title: string;
  lines: string[];
}

export function IsnadGraph({ graph }: { graph: GraphResponse }) {
  const [nodes, setNodes] = useState<NarratorNode[]>([]);
  const [edges, setEdges] = useState<Edge[]>([]);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [pickedNodeId, setPickedNodeId] = useState<string | null>(null);
  const [flow, setFlow] = useState<{ fitView: (options?: Record<string, unknown>) => void } | null>(null);

  const baseNodes = useMemo<NarratorNode[]>(
    () =>
      graph.nodes.map((node) => ({
        id: node.id,
        type: 'narrator' as const,
        position: { x: 0, y: 0 },
        draggable: false,
        // React Flow measures the DOM node; ELK needs the same box, so both get
        // the fixed size instead of letting the label decide.
        width: NODE_WIDTH,
        height: NODE_HEIGHT,
        style: { width: NODE_WIDTH, height: NODE_HEIGHT },
        data: {
          label: node.label,
          role: node.id === 'root:prophet' ? 'prophet' : node.id.startsWith('src:') ? 'compiler' : 'narrator',
          tabaqa: node.tabaqa,
          isCompanion: node.isCompanion,
          isMadar: node.isMadar,
          needsReview: node.needsReview,
        },
      })),
    [graph.nodes],
  );

  const baseEdges = useMemo<Edge[]>(
    () =>
      graph.edges.map((edge) => {
        const color =
          edge.kind === 'muallaq' ? '#dc2626' : edge.kind === 'mursal' ? '#d97706' : '#94a3b8';
        const width = Math.min(1 + edge.hadithIds.length * 1.1, 4.5);

        return {
          id: `${edge.from}->${edge.to}`,
          source: edge.from,
          target: edge.to,
          type: 'smoothstep',
          style: {
            stroke: color,
            strokeWidth: width,
            strokeDasharray: edge.kind === 'connected' ? undefined : '7 5',
          },
          markerEnd: { type: MarkerType.ArrowClosed, color, width: 16, height: 16 },
        } satisfies Edge;
      }),
    [graph.edges],
  );

  useEffect(() => {
    let cancelled = false;

    const run = async () => {
      const layouted = await elk.layout({
        id: 'root',
        layoutOptions: {
          'elk.algorithm': 'layered',
          'elk.direction': 'DOWN',
          'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF',
          'elk.layered.spacing.nodeNodeBetweenLayers': '70',
          'elk.spacing.nodeNode': '38',
          'elk.padding': '[top=24,left=24,bottom=24,right=24]',
        },
        children: baseNodes.map((node) => ({ id: node.id, width: NODE_WIDTH, height: NODE_HEIGHT })),
        edges: baseEdges.map((edge) => ({
          id: edge.id,
          sources: [edge.source],
          targets: [edge.target],
        })),
      });

      if (cancelled) return;

      const positions = new Map(
        (layouted.children ?? []).map((child) => [
          child.id,
          { x: child.x ?? 0, y: child.y ?? 0 },
        ]),
      );

      setNodes(
        baseNodes.map((node) => {
          const position = positions.get(node.id) ?? { x: 0, y: 0 };
          return {
            ...node,
            position,
            sourcePosition: Position.Bottom,
            targetPosition: Position.Top,
            width: NODE_WIDTH,
            height: NODE_HEIGHT,
          };
        }),
      );
      setEdges(baseEdges);
    };

    void run();

    return () => {
      cancelled = true;
    };
  }, [baseNodes, baseEdges]);

  /** Path highlight: everything between the Prophet and the compiler that passes through the clicked narrator. */
  const highlighted = useMemo(() => {
    if (!pickedNodeId || edges.length === 0) return null;

    const forward = new Map<string, string[]>();
    const backward = new Map<string, string[]>();
    for (const edge of edges) {
      forward.set(edge.source, [...(forward.get(edge.source) ?? []), edge.target]);
      backward.set(edge.target, [...(backward.get(edge.target) ?? []), edge.source]);
    }

    const walk = (start: string, adjacency: Map<string, string[]>) => {
      const seen = new Set<string>([start]);
      const queue = [start];
      while (queue.length > 0) {
        const current = queue.shift() as string;
        for (const next of adjacency.get(current) ?? []) {
          if (!seen.has(next)) {
            seen.add(next);
            queue.push(next);
          }
        }
      }
      return seen;
    };

    // upstream back to the Prophet, downstream on to the compiler
    const upstream = walk(pickedNodeId, backward);
    const downstream = walk(pickedNodeId, forward);
    upstream.add('root:prophet');
    const nodeIds = new Set<string>();
    for (const id of upstream) if (downstream.has(id) || id === pickedNodeId) nodeIds.add(id);
    for (const id of downstream) if (upstream.has(id) || id === pickedNodeId) nodeIds.add(id);
    for (const id of upstream) nodeIds.add(id);
    for (const id of downstream) nodeIds.add(id);

    const edgeIds = new Set<string>();
    for (const edge of edges) {
      if (nodeIds.has(edge.source) && nodeIds.has(edge.target)) edgeIds.add(edge.id);
    }

    return { nodeIds, edgeIds };
  }, [pickedNodeId, edges]);

  useEffect(() => {
    if (!highlighted || !flow) return;
    const ids = Array.from(highlighted.nodeIds).map((id) => ({ id }));
    const timers = [90, 420].map((delay) =>
      window.setTimeout(() => {
        try {
          flow.fitView({ nodes: ids, padding: 0.25, duration: 450 });
        } catch {
          /* the canvas may still be measuring */
        }
      }, delay),
    );
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [highlighted, flow]);

  const displayNodes = useMemo(
    () =>
      nodes.map((node) => ({
        ...node,
        style: {
          ...node.style,
          opacity: highlighted === null || highlighted.nodeIds.has(node.id) ? 1 : 0.3,
          boxShadow:
            highlighted !== null && highlighted.nodeIds.has(node.id)
              ? '0 0 0 3px rgba(180,83,9,0.55), 0 6px 18px rgba(0,0,0,0.12)'
              : 'none',
          borderRadius: 18,
          transition: 'opacity 150ms ease, box-shadow 150ms ease',
        },
      })),
    [nodes, highlighted],
  );

  const displayEdges = useMemo(
    () =>
      edges.map((edge) => {
        const isOnPath = highlighted === null || highlighted.edgeIds.has(edge.id);
        const baseWidth =
          typeof edge.style?.strokeWidth === 'number' ? edge.style.strokeWidth : 1;
        return {
          ...edge,
          style: {
            ...edge.style,
            opacity: isOnPath ? 1 : 0.16,
            stroke: isOnPath && highlighted !== null ? '#b45309' : edge.style?.stroke,
            strokeWidth: isOnPath && highlighted !== null ? baseWidth + 2 : baseWidth,
            transition: 'opacity 150ms ease',
          },
          zIndex: isOnPath && highlighted !== null ? 4 : 0,
        } satisfies Edge;
      }),
    [edges, highlighted],
  );

  const onNodeClick = useCallback(
    (_event: unknown, node: NarratorNode) => {
      const graphNode = graph.nodes.find((candidate) => candidate.id === node.id);
      if (!graphNode) return;

      const lines = [
        graphNode.isCompanion ? 'صحابي — آخر الإسناد من جهة النبي ﷺ' : 'راوٍ',
        graphNode.tabaqa ? `طبقة تقريبية: ${graphNode.tabaqa}` : '',
        graphNode.isMadar ? 'مدار الحديث: كل الطرق في هذه المجموعة بتمرّ من هنا' : '',
        graphNode.needsReview ? 'معلَّم للمراجعة: الربط غير مؤكد (M3)' : '',
      ].filter(Boolean);

      setPickedNodeId((current) => (current === node.id ? null : node.id));
      setSelection({ kind: 'node', title: graphNode.label, lines });
    },
    [graph.nodes],
  );

  const onEdgeClick = useCallback(
    (_event: unknown, edge: Edge) => {
      const graphEdge = graph.edges.find(
        (candidate) => `${candidate.from}->${candidate.to}` === edge.id,
      );
      if (!graphEdge) return;

      const from = graph.nodes.find((node) => node.id === graphEdge.from)?.label ?? graphEdge.from;
      const to = graph.nodes.find((node) => node.id === graphEdge.to)?.label ?? graphEdge.to;

      setSelection({
        kind: 'edge',
        title: `${from} ← ${to}`,
        lines: [
          `عدد الأحاديث: ${graphEdge.hadithIds.length} (${graphEdge.hadithIds.join('، ')})`,
          graphEdge.terms.length > 0 ? `صيغ التحمل: ${graphEdge.terms.join('، ')}` : 'صيغة التحمل غير مذكورة',
          `نوع الوصلة: ${
            graphEdge.kind === 'connected'
              ? 'متصل'
              : graphEdge.kind === 'muallaq'
                ? 'معلّق (أول الإسناد محذوف)'
                : 'مرسل'
          }`,
          `درجة الثقة في التقطيع: ${graphEdge.confidence.toFixed(2)}`,
        ],
      });
    },
    [graph.edges, graph.nodes],
  );

  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_20rem]">
      <div className="isnad-canvas relative h-[76vh] min-h-[30rem] overflow-hidden rounded-2xl border border-border">
        {nodes.length === 0 ? (
          <p className="absolute inset-0 z-10 grid place-items-center text-sm text-muted">
            جاري ترتيب الطبقات…
          </p>
        ) : null}
        <ReactFlow
          dir="rtl"
          nodes={displayNodes}
          edges={displayEdges}
          nodeTypes={nodeTypes}
          onNodeClick={onNodeClick}
          onEdgeClick={onEdgeClick}
          onInit={(instance) => setFlow(instance as unknown as { fitView: (options?: Record<string, unknown>) => void })}
          onPaneClick={() => {
            setSelection(null);
            setPickedNodeId(null);
          }}
          fitView
          fitViewOptions={{ padding: 0.28 }}
          nodesDraggable={false}
          nodesConnectable={false}
          edgesFocusable={false}
          minZoom={0.25}
          proOptions={{ hideAttribution: false }}
        >
          <Background gap={22} size={1} color="var(--grid-dot, #d6cfc0)" />
          <Controls showInteractive={false} position="bottom-left" />
          </ReactFlow>
      </div>

      <aside className="space-y-4">
        <section className="rounded-2xl border border-border bg-surface p-4 text-sm leading-relaxed">
          <h2 className="mb-2 text-base font-semibold">المفتاح</h2>
          <ul className="space-y-1.5 text-[13px] text-muted">
            <li>لون العقدة = الطبقة (الفاتح أقرب للنبي ﷺ).</li>
            <li className="text-amber-700 dark:text-amber-500">
              اضغط على أي راوٍ لإبراز مساره الكامل من النبي ﷺ حتى المصنّف — والضغط على الخلفية يلغي الإبراز.
            </li>
            <li>عقدة بحدود دائرية = صحابي.</li>
            <li>هالة حول العقدة = مدار الحديث.</li>
            <li>سُمك الوصلة = عدد الأحاديث التي تمرّ منها.</li>
            <li>خط متقطع = إسناد معلّق أو مرسل.</li>
            <li>⚠ = ربط يحتاج مراجعة بشرية.</li>
          </ul>
        </section>

        <section className="rounded-2xl border border-border bg-surface p-4 text-sm leading-relaxed">
          <h2 className="mb-2 text-base font-semibold">التفاصيل</h2>
          {selection ? (
            <div className="space-y-1.5">
              <p className="font-semibold">{selection.title}</p>
              {selection.lines.map((line) => (
                <p key={line} className="text-[13px] text-muted">
                  {line}
                </p>
              ))}
            </div>
          ) : (
            <p className="text-[13px] text-muted">
              اضغط على راوٍ أو على وصلة لعرض صيغ التحمل وأرقام الأحاديث.
            </p>
          )}
        </section>
      </aside>
    </div>
  );
}
