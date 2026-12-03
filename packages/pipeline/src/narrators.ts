import { pathToFileURL } from 'node:url';

import {
  type ChainKind,
  type ChainRecord,
  type ExtractedLink,
  type NarratorEntry,
  NarratorTableSchema,
} from '@isnad/shared';

import { normalizeForMatch } from './lib/arabic';
import { readJson, readJsonl, writeJson } from './lib/io';
import { paths } from './lib/paths';

/**
 * Phase 1, stage 4 — attach a narrator key to every verbatim name.
 *
 * The table is hand-built (`data/curated/narrators.json`), which is the
 * "semi-manual" half PLAN §5.4 asks for. This stage only joins: it never edits
 * `rawName`, never chooses between two candidates, and fails loudly when a name
 * has no entry — a silent miss here would drop a narrator out of the graph.
 *
 * It also settles the one kind the rules cannot know: a chain whose last link
 * is not a Companion is a mursal chain.
 */

export interface ResolvedLink extends ExtractedLink {
  narratorKey: string;
}

export interface ResolvedChain extends Omit<ChainRecord, 'links' | 'kind'> {
  kind: ChainKind;
  links: ResolvedLink[];
}

export function indexNarrators(table: { narrators: NarratorEntry[] }): Map<string, NarratorEntry> {
  const index = new Map<string, NarratorEntry>();
  for (const entry of table.narrators) {
    for (const raw of entry.rawNames) {
      const key = normalizeForMatch(raw);
      if (index.has(key)) {
        throw new Error(`narrator table lists «${raw}» twice (${index.get(key)?.narratorKey})`);
      }
      index.set(key, entry);
    }
  }
  return index;
}

export function resolveChains(
  chains: readonly ChainRecord[],
  table: { narrators: NarratorEntry[] },
): ResolvedChain[] {
  const index = indexNarrators(table);

  return chains.map((chain) => {
    const links = chain.links.map((link) => {
      const entry = index.get(normalizeForMatch(link.rawName));
      if (!entry) {
        throw new Error(
          `ref ${chain.refNumber}: «${link.rawName}» has no narrator entry — ` +
            'add it to data/curated/narrators.json',
        );
      }
      return { ...link, narratorKey: entry.narratorKey };
    });

    const last = links.at(-1);
    const lastEntry = last ? index.get(normalizeForMatch(last.rawName)) : undefined;
    const kind: ChainKind =
      chain.kind === 'main' && lastEntry && !lastEntry.isCompanion ? 'mursal' : chain.kind;

    return { ...chain, kind, links };
  });
}

export interface NarratorOptions {
  chainsPath?: string;
  tablePath?: string;
  outputPath?: string;
}

/** CLI entry: validates the table against the slice and writes the used rows. */
export async function narrators(
  options: NarratorOptions = {},
): Promise<{ narrators: NarratorEntry[]; chains: ResolvedChain[] }> {
  const chains = await readJsonl<ChainRecord>(options.chainsPath ?? paths.chains);
  const table = NarratorTableSchema.parse(await readJson(options.tablePath ?? paths.narratorsIn));
  const resolved = resolveChains(chains, table);

  const usage = new Map<string, number>();
  for (const chain of resolved) {
    for (const link of chain.links) {
      usage.set(link.narratorKey, (usage.get(link.narratorKey) ?? 0) + 1);
    }
  }

  const used = table.narrators
    .filter((entry) => usage.has(entry.narratorKey))
    .map((entry) => ({ ...entry, occurrences: usage.get(entry.narratorKey) ?? 0 }));

  const unused = table.narrators
    .filter((entry) => !usage.has(entry.narratorKey))
    .map((entry) => entry.narratorKey);

  await writeJson(options.outputPath ?? paths.narrators, {
    $comment:
      'Narrators actually referenced by chains-20.jsonl. `occurrences` counts chain links, ' +
      'not hadiths. Keys are internal to this project; they are not scholarly identities.',
    total: used.length,
    needsReview: used.filter((entry) => entry.needsReview).map((entry) => entry.narratorKey),
    unusedInTable: unused,
    narrators: used,
  });

  return { narrators: used, chains: resolved };
}

async function main(): Promise<void> {
  const { narrators: used, chains } = await narrators();
  const flagged = used.filter((entry) => entry.needsReview);
  const mursal = chains.filter((chain) => chain.kind === 'mursal');

  console.log(
    `narrators: ${used.length} resolved, ${flagged.length} flagged, ` +
      `${mursal.length} mursal chain(s)`,
  );
  for (const entry of flagged) {
    console.log(`  needs review: ${entry.canonicalName} (${entry.narratorKey}) — ${entry.note}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
