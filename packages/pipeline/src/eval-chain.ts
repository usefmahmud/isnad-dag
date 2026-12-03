import { pathToFileURL } from 'node:url';

import { type ChainRecord, normalizeNameKey } from '@isnad/shared';

import { type Scores, lcs, loadGold, round, score } from './eval/lib';
import { chainsFromSplit } from './extract-chain';
import { writeJson } from './lib/io';
import { paths } from './lib/paths';
import { splitHadith } from './split-isnad';

/**
 * `eval:chain` — link-level precision/recall of the chain segmenter.
 *
 * A link matches when its normalised name matches at the aligned position;
 * the transmission term is compared separately because a wrong term at the
 * right position is a smaller error than a missing narrator, and the two must
 * not be scored the same way. Chains are aligned greedily by kind, then by
 * longest common subsequence of names — a chain that lost one narrator in the
 * middle still scores its correct links.
 */

export const CHAIN_THRESHOLD = 0.95;

interface ChainFailure {
  hadithId: string;
  gold: string[];
  predicted: string[];
  goldKinds: string[];
  predictedKinds: string[];
  f1: number;
}

export interface ChainEvalResult {
  records: number;
  links: Scores;
  termAccuracy: number;
  kindRecordAccuracy: number;
  positionZeroAccuracy: number;
  verbatimViolations: number;
  threshold: number;
  passed: boolean;
  failures: ChainFailure[];
}

function names(chain: ChainRecord | { links: Array<{ rawName: string }> }): string[] {
  return chain.links.map((link) => normalizeNameKey(link.rawName));
}

export async function evalChain(goldPath = paths.goldSet): Promise<ChainEvalResult> {
  const gold = await loadGold(goldPath);

  let goldLinks = 0;
  let predictedLinks = 0;
  let matchedLinks = 0;
  let termGold = 0;
  let termMatched = 0;
  let kindRecords = 0;
  let positionZero = 0;
  let positionZeroTotal = 0;
  let verbatimViolations = 0;
  const failures: ChainFailure[] = [];

  for (const row of gold) {
    const split = splitHadith({
      hadithId: row.hadithId,
      book: row.book,
      refNumber: row.refNumber ?? 1,
      // Eval does not cluster; the M1 contract still wants a positive id.
      clusterId: 1,
      arabicText: row.arabicText,
    });
    const predicted = chainsFromSplit(split);

    for (const chain of predicted) {
      for (const link of chain.links) {
        if (!split.isnadText.includes(link.rawName)) verbatimViolations += 1;
      }
    }

    const used = new Set<number>();
    let recordMatched = 0;

    for (const goldChain of row.chains) {
      let bestIndex = -1;
      let bestOverlap = -1;
      predicted.forEach((candidate, index) => {
        if (used.has(index)) return;
        if (candidate.kind !== goldChain.kind) return;
        const overlap = lcs(names(goldChain), names(candidate)).length;
        if (overlap > bestOverlap) {
          bestOverlap = overlap;
          bestIndex = index;
        }
      });
      if (bestIndex === -1) {
        bestIndex = predicted.findIndex((_, index) => !used.has(index));
      }
      if (bestIndex === -1) {
        goldLinks += goldChain.links.length;
        continue;
      }
      used.add(bestIndex);
      const candidate = predicted[bestIndex] as ChainRecord;

      const goldNames = names(goldChain);
      const predictedNames = names(candidate);
      const matched = lcs(goldNames, predictedNames).length;
      matchedLinks += matched;
      recordMatched += matched;
      goldLinks += goldChain.links.length;
      predictedLinks += candidate.links.length;

      // Term accuracy over the links whose name aligned, in order.
      const aligned = alignLinks(goldChain.links, candidate.links);
      termGold += aligned.length;
      termMatched += aligned.filter((pair) => sameTerm(pair[0], pair[1])).length;

      if (goldChain === row.chains[0]) {
        positionZeroTotal += 1;
        const firstGold = goldChain.links[0];
        const firstPredicted = candidate.links[0];
        if (
          firstGold &&
          firstPredicted &&
          normalizeNameKey(firstGold.rawName) === normalizeNameKey(firstPredicted.rawName)
        ) {
          positionZero += 1;
        }
      }
    }

    for (const [index, candidate] of predicted.entries()) {
      if (!used.has(index)) predictedLinks += candidate.links.length;
    }

    const goldKinds = row.chains.map((chain) => chain.kind).sort();
    const predictedKinds = predicted.map((chain) => chain.kind).sort();
    if (goldKinds.join('|') === predictedKinds.join('|')) kindRecords += 1;

    const goldCount = row.chains.reduce((sum, chain) => sum + chain.links.length, 0);
    if (recordMatched < goldCount) {
      failures.push({
        hadithId: row.hadithId,
        gold: row.chains.flatMap((chain) => names(chain)),
        predicted: predicted.flatMap((chain) => names(chain)),
        goldKinds,
        predictedKinds,
        f1: round(goldCount === 0 ? 0 : recordMatched / goldCount),
      });
    }
  }

  const links = score(matchedLinks, predictedLinks, goldLinks);
  const result: ChainEvalResult = {
    records: gold.length,
    links,
    termAccuracy: round(termGold === 0 ? 0 : termMatched / termGold),
    kindRecordAccuracy: round(kindRecords / gold.length),
    positionZeroAccuracy: round(positionZeroTotal === 0 ? 0 : positionZero / positionZeroTotal),
    verbatimViolations,
    threshold: CHAIN_THRESHOLD,
    passed: links.f1 >= CHAIN_THRESHOLD && verbatimViolations === 0,
    failures,
  };

  await writeJson(paths.evalChains, result);
  return result;
}

function sameTerm(
  left: { transmissionTerm: string | null },
  right: { transmissionTerm: string | null },
): boolean {
  if (left.transmissionTerm === null || right.transmissionTerm === null) {
    return left.transmissionTerm === right.transmissionTerm;
  }
  return (
    normalizeNameKey(left.transmissionTerm) === normalizeNameKey(right.transmissionTerm)
  );
}

/** Pairs links at the positions the LCS alignment keeps. */
function alignLinks<L extends { rawName: string }, R extends { rawName: string }>(
  left: readonly L[],
  right: readonly R[],
): Array<[L, R]> {
  const leftKeys = left.map((link) => normalizeNameKey(link.rawName));
  const rightKeys = right.map((link) => normalizeNameKey(link.rawName));
  const pairs: Array<[L, R]> = [];
  let i = 0;
  let j = 0;
  while (i < leftKeys.length && j < rightKeys.length) {
    if (leftKeys[i] === rightKeys[j]) {
      pairs.push([left[i] as L, right[j] as R]);
      i += 1;
      j += 1;
    } else if (leftKeys.slice(i + 1).includes(rightKeys[j] as string)) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return pairs;
}

export function printChainEval(result: ChainEvalResult): void {
  console.log(
    `eval:chain — ${result.records} records, link P ${result.links.precision} ` +
      `R ${result.links.recall} F1 ${result.links.f1} ` +
      `(${result.links.matched}/${result.links.gold} gold links)`,
  );
  console.log(
    `term accuracy ${result.termAccuracy}, kind per record ${result.kindRecordAccuracy}, ` +
      `position-0 ${result.positionZeroAccuracy}, verbatim violations ${result.verbatimViolations}`,
  );
  console.log(`threshold ${result.threshold} → ${result.passed ? 'PASS' : 'FAIL'}`);
  for (const failure of result.failures.slice(0, 10)) {
    console.log(`  ${failure.hadithId} f1 ${failure.f1} kinds ${failure.goldKinds}→${failure.predictedKinds}`);
    console.log(`    gold: ${failure.gold.join(' → ')}`);
    console.log(`    pred: ${failure.predicted.join(' → ')}`);
  }
  if (result.failures.length > 10) {
    console.log(`  … ${result.failures.length - 10} more in ${paths.evalChains}`);
  }
}

async function main(): Promise<void> {
  const result = await evalChain();
  printChainEval(result);
  if (!result.passed) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
