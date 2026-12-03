'use client';

import dynamic from 'next/dynamic';
import type { GraphResponse } from '@isnad/shared';

/**
 * React Flow + ELK are ~500 kB combined. The page server-renders the texts and
 * the disclaimer; the canvas is loaded on the client only, so first paint does
 * not wait for the layout engine.
 */
const IsnadGraphImpl = dynamic(() => import('./isnad-graph').then((mod) => mod.IsnadGraph), {
  ssr: false,
  loading: () => (
    <div className="h-[70vh] min-h-[28rem] animate-pulse rounded-2xl border border-border bg-surface" />
  ),
});

export function IsnadGraph(props: { graph: GraphResponse }) {
  return <IsnadGraphImpl graph={props.graph} />;
}
