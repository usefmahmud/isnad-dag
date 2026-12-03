import { pathToFileURL } from 'node:url';

import { writeJson } from './lib/io';
import { loadGold } from './eval/lib';
import { paths } from './lib/paths';

/**
 * `eval:stats` — composition of the gold set and who has signed it.
 *
 * The plan treats the gold set as ground truth only after a qualified human has
 * reviewed it (Q3 in decisions.md). This command is how the owner sees how much
 * of the set is signed and how much is still pending, without reading JSONL.
 */

export interface StatsResult {
  records: number;
  perBook: Record<string, number>;
  perStratum: Record<string, number>;
  perKind: Record<string, number>;
  chains: number;
  links: number;
  reviewers: Record<string, number>;
  pending: string[];
}

export async function evalStats(goldPath = paths.goldSet): Promise<StatsResult> {
  const gold = await loadGold(goldPath);

  const perBook: Record<string, number> = {};
  const perStratum: Record<string, number> = {};
  const perKind: Record<string, number> = {};
  const reviewers: Record<string, number> = {};
  const pending: string[] = [];
  let chains = 0;
  let links = 0;

  for (const row of gold) {
    perBook[row.book] = (perBook[row.book] ?? 0) + 1;
    for (const stratum of row.strata) {
      perStratum[stratum] = (perStratum[stratum] ?? 0) + 1;
    }
    for (const chain of row.chains) {
      chains += 1;
      links += chain.links.length;
      perKind[chain.kind] = (perKind[chain.kind] ?? 0) + 1;
    }
    if (row.reviewer.trim().length === 0) {
      pending.push(row.hadithId);
    } else {
      reviewers[row.reviewer] = (reviewers[row.reviewer] ?? 0) + 1;
    }
  }

  const result: StatsResult = {
    records: gold.length,
    perBook,
    perStratum,
    perKind,
    chains,
    links,
    reviewers,
    pending,
  };

  await writeJson(paths.evalStats, result);
  return result;
}

export function printStats(result: StatsResult): void {
  console.log(
    `eval:stats — ${result.records} records, ${result.chains} chains, ${result.links} links`,
  );
  console.log(`  books: ${format(result.perBook)}`);
  console.log(`  strata: ${format(result.perStratum)}`);
  console.log(`  kinds: ${format(result.perKind)}`);
  console.log(`  reviewers: ${format(result.reviewers)}`);
  console.log(`  pending review: ${result.pending.length}`);
}

function format(record: Record<string, number>): string {
  return Object.entries(record)
    .map(([key, value]) => `${key}=${value}`)
    .join(' ');
}

async function main(): Promise<void> {
  const result = await evalStats();
  printStats(result);
  if (result.pending.length > 0) {
    console.log(`pending: ${result.pending.join(', ')}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
