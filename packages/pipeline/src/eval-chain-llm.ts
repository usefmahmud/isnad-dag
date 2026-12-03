import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

import { type ChainRecord, ChainRecordSchema, type SplitResult, SplitResultSchema, normalizeNameKey } from '@isnad/shared';

import { type Scores, lcs, loadGold, locateText, round, score } from './eval/lib';
import { readJsonl, writeJson } from './lib/io';
import { outDir, paths } from './lib/paths';

/**
 * `eval:chain-llm` — the same gold-set measurements for a file of predicted
 * chains, so the batched LLM pass is judged with the rules' own yardstick.
 *
 * Three families of numbers:
 * - boundary: exact cut vs gold, plus word precision/recall (a one-word miss is
 *   not the same error as cutting into the matn);
 * - chain links: P/R/F1 over normalised names, aligned by kind then LCS;
 * - contract checks: transmission-term accuracy, kind per record, position 0,
 *   and verbatim violations (`rawName` must be a slice of the predicted isnad).
 */

export interface BoundaryScores {
  exact: number;
  accuracy: number;
  wordPrecision: number;
  wordRecall: number;
  wordF1: number;
  meanWordOffset: number;
}

export interface LlmEvalResult {
  records: number;
  predictedRecords: number;
  missing: string[];
  links: Scores;
  termAccuracy: number;
  kindRecordAccuracy: number;
  positionZeroAccuracy: number;
  verbatimViolations: number;
  boundary: BoundaryScores | null;
  strata: Record<string, { records: number; links: Scores; kindRecordAccuracy: number }>;
  boundaryFailures: Array<{
    hadithId: string;
    goldCut: number;
    predictedCut: number;
    goldTail: string;
    predictedTail: string;
  }>;
  failures: Array<{ hadithId: string; gold: string[]; predicted: string[]; f1: number }>;
}

function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

function names(chain: { links: Array<{ rawName: string }> }): string[] {
  return chain.links.map((link) => normalizeNameKey(link.rawName));
}

function sameTerm(
  left: { transmissionTerm: string | null },
  right: { transmissionTerm: string | null },
): boolean {
  if (left.transmissionTerm === null || right.transmissionTerm === null) {
    return left.transmissionTerm === right.transmissionTerm;
  }
  return normalizeNameKey(left.transmissionTerm) === normalizeNameKey(right.transmissionTerm);
}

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

export interface EvalLlmOptions {
  predictionsPath: string;
  splitsPath?: string;
  goldPath?: string;
  outputPath?: string;
}

export async function evalChainLlm(options: EvalLlmOptions): Promise<LlmEvalResult> {
  const gold = await loadGold(options.goldPath ?? paths.goldSet);
  const predictedRows = (await readJsonl<unknown>(options.predictionsPath)).map((row, index) => {
    const parsed = ChainRecordSchema.safeParse(row);
    if (!parsed.success) throw new Error(`${options.predictionsPath}:${index + 1} is not a ChainRecord`);
    return parsed.data;
  });
  const byHadith = new Map<string, ChainRecord[]>();
  for (const row of predictedRows) {
    const bucket = byHadith.get(row.hadithId) ?? [];
    bucket.push(row);
    byHadith.set(row.hadithId, bucket);
  }

  let splitRows: Map<string, SplitResult> | null = null;
  if (options.splitsPath) {
    try {
      splitRows = new Map(
        (await readJsonl<unknown>(options.splitsPath)).map((row) => {
          const parsed = SplitResultSchema.parse(row);
          return [parsed.hadithId, parsed] as const;
        }),
      );
    } catch {
      splitRows = null;
    }
  }

  let goldLinks = 0;
  let predictedLinks = 0;
  let matchedLinks = 0;
  let termGold = 0;
  let termMatched = 0;
  let kindRecords = 0;
  let positionZero = 0;
  let positionZeroTotal = 0;
  let verbatimViolations = 0;
  const failures: LlmEvalResult['failures'] = [];
  const boundaryFailures: LlmEvalResult['boundaryFailures'] = [];
  const missing: string[] = [];
  const strataTotals = new Map<string, { records: number; links: number; predicted: number; matched: number }>();

  // Boundary metrics
  let exact = 0;
  let boundaryTotal = 0;
  let goldWords = 0;
  let predictedWords = 0;
  let matchedWords = 0;
  let offsetSum = 0;

  for (const row of gold) {
    const predicted = byHadith.get(row.hadithId) ?? [];
    if (predicted.length === 0) {
      missing.push(row.hadithId);
      goldLinks += row.chains.reduce((sum, chain) => sum + chain.links.length, 0);
      continue;
    }

    const split = splitRows?.get(row.hadithId);
    if (split) {
      const predictedCut = locateText(row.arabicText, split.matnText);
      const predictedIsnadWords = wordCount(row.arabicText.slice(0, Math.max(0, predictedCut)));
      const goldIsnadWords = wordCount(row.isnadText);
      boundaryTotal += 1;
      goldWords += goldIsnadWords;
      predictedWords += predictedIsnadWords;
      matchedWords += Math.min(goldIsnadWords, predictedIsnadWords);
      offsetSum += Math.abs(goldIsnadWords - predictedIsnadWords);
      if (predictedCut === row.goldCut) exact += 1;
      else {
        boundaryFailures.push({
          hadithId: row.hadithId,
          goldCut: row.goldCut,
          predictedCut,
          goldTail: row.arabicText.slice(Math.max(0, row.goldCut - 40), row.goldCut + 30),
          predictedTail: row.arabicText.slice(Math.max(0, predictedCut - 40), predictedCut + 30),
        });
      }
    }

    for (const chain of predicted) {
      for (const link of chain.links) {
        if (split && !split.isnadText.includes(link.rawName)) verbatimViolations += 1;
      }
    }

    const used = new Set<number>();
    let recordMatched = 0;
    let recordGold = 0;

    for (const [goldIndex, goldChain] of row.chains.entries()) {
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
      if (bestIndex === -1) bestIndex = predicted.findIndex((_, index) => !used.has(index));
      goldLinks += goldChain.links.length;
      recordGold += goldChain.links.length;
      if (bestIndex === -1) continue;

      used.add(bestIndex);
      const candidate = predicted[bestIndex] as ChainRecord;
      const matched = lcs(names(goldChain), names(candidate)).length;
      matchedLinks += matched;
      recordMatched += matched;
      predictedLinks += candidate.links.length;

      const aligned = alignLinks(goldChain.links, candidate.links);
      termGold += aligned.length;
      termMatched += aligned.filter((pair) => sameTerm(pair[0], pair[1])).length;

      if (goldIndex === 0) {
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

    if (recordMatched < recordGold) {
      failures.push({
        hadithId: row.hadithId,
        gold: row.chains.flatMap((chain) => names(chain)),
        predicted: predicted.flatMap((chain) => names(chain)),
        f1: round(recordGold === 0 ? 0 : recordMatched / recordGold),
      });
    }

    for (const stratum of row.strata) {
      const entry = strataTotals.get(stratum) ?? { records: 0, links: 0, predicted: 0, matched: 0 };
      entry.records += 1;
      entry.links += recordGold;
      entry.predicted += predicted.reduce((sum, chain) => sum + chain.links.length, 0);
      entry.matched += recordMatched;
      strataTotals.set(stratum, entry);
    }
  }

  const links = score(matchedLinks, predictedLinks, goldLinks);
  const boundary: BoundaryScores | null =
    boundaryTotal === 0
      ? null
      : {
          exact,
          accuracy: round(exact / boundaryTotal),
          wordPrecision: round(predictedWords === 0 ? 0 : matchedWords / predictedWords),
          wordRecall: round(goldWords === 0 ? 0 : matchedWords / goldWords),
          wordF1: round(
            predictedWords + goldWords === 0 ? 0 : (2 * matchedWords) / (predictedWords + goldWords),
          ),
          meanWordOffset: round(offsetSum / boundaryTotal, 2),
        };

  const result: LlmEvalResult = {
    records: gold.length,
    predictedRecords: byHadith.size,
    missing,
    links,
    termAccuracy: round(termGold === 0 ? 0 : termMatched / termGold),
    kindRecordAccuracy: round(kindRecords / gold.length),
    positionZeroAccuracy: round(positionZeroTotal === 0 ? 0 : positionZero / positionZeroTotal),
    verbatimViolations,
    boundary,
    boundaryFailures,
    strata: Object.fromEntries(
      [...strataTotals.entries()].map(([name, entry]) => [
        name,
        {
          records: entry.records,
          links: score(entry.matched, entry.predicted, entry.links),
          kindRecordAccuracy: 0,
        },
      ]),
    ),
    failures,
  };

  await writeJson(options.outputPath ?? resolve(outDir, 'eval-chains-llm.json'), result);
  return result;
}

export function printLlmEval(result: LlmEvalResult): void {
  console.log(
    `eval:chain-llm — ${result.predictedRecords}/${result.records} records predicted, ` +
      `missing ${result.missing.length}`,
  );
  console.log(
    `  links P ${result.links.precision} R ${result.links.recall} F1 ${result.links.f1} ` +
      `(matched ${result.links.matched} / gold ${result.links.gold})`,
  );
  console.log(
    `  term ${result.termAccuracy} · kind/record ${result.kindRecordAccuracy} · ` +
      `position-0 ${result.positionZeroAccuracy} · verbatim violations ${result.verbatimViolations}`,
  );
  if (result.boundary) {
    console.log(
      `  boundary exact ${result.boundary.exact}/${result.records} ` +
        `(${result.boundary.accuracy}) · words P ${result.boundary.wordPrecision} ` +
        `R ${result.boundary.wordRecall} · mean offset ${result.boundary.meanWordOffset} words`,
    );
  }
  for (const [name, entry] of Object.entries(result.strata)) {
    console.log(`  ${name}: ${entry.records} records, link F1 ${entry.links.f1}`);
  }
  for (const failure of result.failures.slice(0, 8)) {
    console.log(`  ${failure.hadithId} f1 ${failure.f1}`);
    console.log(`    gold: ${failure.gold.join(' → ')}`);
    console.log(`    pred: ${failure.predicted.join(' → ')}`);
  }
}

function parseArgs(argv: readonly string[]): EvalLlmOptions | null {
  let predictionsPath = paths.chainsLlm;
  let splitsPath: string | undefined;
  let goldPath: string | undefined;
  let outputPath: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    const next = () => argv[++index]!;
    if (arg === '--predictions') predictionsPath = resolve(next());
    else if (arg === '--splits') splitsPath = resolve(next());
    else if (arg === '--gold') goldPath = resolve(next());
    else if (arg === '--output') outputPath = resolve(next());
    else if (arg === '--help' || arg === '-h') return null;
    else throw new Error(`unknown argument ${arg}`);
  }
  return { predictionsPath, splitsPath, goldPath, outputPath };
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  if (!options) {
    console.log('eval:chain-llm --predictions FILE [--splits FILE] [--gold FILE] [--output FILE]');
    return;
  }
  printLlmEval(await evalChainLlm(options));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
