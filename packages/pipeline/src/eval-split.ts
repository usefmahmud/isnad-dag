import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

import { type SplitResult, SplitResultSchema } from '@isnad/shared';

import { writeJson } from './lib/io';
import { loadGold, locateText, round } from './eval/lib';
import { paths } from './lib/paths';
import { splitHadith } from './split-isnad';

/**
 * `eval:split` — boundary accuracy of a splitter against the gold set.
 *
 * Three numbers matter, and the report always carries all of them:
 * - `boundaryAccuracy`: the predicted cut is exactly the gold cut (whitespace
 *   trimmed). This is the acceptance gate (>= 0.97).
 * - `tolerantAccuracy`: the cut is within ±1 word of the gold cut. A cut one
 *   word early is a boundary miss with negligible word damage, so the two
 *   accuracies together say whether a row is *structurally* wrong or merely
 *   off by a connective.
 * - word precision/recall: how many words of the isnad land on the right side.
 *
 * `--splits <file>` scores a stored `SplitResult` JSONL (a rules run, or an LLM
 * run) instead of calling `splitHadith`, so every candidate boundary is graded
 * by the exact same code path and the table cannot compare apples to oranges.
 */

export const SPLIT_THRESHOLD = 0.97;

/** A cut within this many words of gold counts as tolerant. */
export const TOLERANT_WORDS = 1;

interface Failure {
  hadithId: string;
  book: string;
  goldCut: number;
  predictedCut: number;
  goldWordIndex: number;
  predictedWordIndex: number;
  goldWindows: string;
  predictedWindows: string;
  reasons: string[];
  confidence: number;
}

export interface SplitEvalResult {
  records: number;
  /** Exact-boundary accuracy: the acceptance gate. */
  boundaryAccuracy: number;
  exact: number;
  /** Accuracy within ±TOLERANT_WORDS words. */
  tolerantAccuracy: number;
  tolerantExact: number;
  wordPrecision: number;
  wordRecall: number;
  wordF1: number;
  meanWordOffset: number;
  threshold: number;
  passed: boolean;
  failures: Failure[];
}

export interface SplitEvalOptions {
  goldPath?: string;
  /** A SplitResult JSONL to grade; when absent the rules splitter runs. */
  splitsPath?: string;
  /** Where to write the result JSON; defaults to `data/out/eval-split.json`. */
  outPath?: string;
}

function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

async function loadSplits(path: string): Promise<Map<string, SplitResult>> {
  const text = await readFile(path, 'utf8');
  const splits = new Map<string, SplitResult>();
  text.split('\n').forEach((line, index) => {
    if (line.trim().length === 0) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (error) {
      throw new Error(`${path}:${index + 1} is not valid JSON — ${String(error)}`);
    }
    const row = SplitResultSchema.parse(parsed);
    splits.set(row.hadithId, row);
  });
  return splits;
}

export async function evalSplit(options: SplitEvalOptions = {}): Promise<SplitEvalResult> {
  const gold = await loadGold(options.goldPath ?? paths.goldSet);
  const stored = options.splitsPath ? await loadSplits(options.splitsPath) : null;
  const outPath = options.outPath ?? paths.evalSplit;

  let exact = 0;
  let tolerant = 0;
  let goldWords = 0;
  let predictedWords = 0;
  let matchedWords = 0;
  let offsetSum = 0;
  const failures: Failure[] = [];

  for (const row of gold) {
    const split = stored
      ? stored.get(row.hadithId)
      : splitHadith({
          hadithId: row.hadithId,
          book: row.book,
          refNumber: row.refNumber ?? 1,
          // Eval does not cluster; the M1 contract still wants a positive id.
          clusterId: 1,
          arabicText: row.arabicText,
        });

    if (!split) {
      throw new Error(`${options.splitsPath}: no split row for ${row.hadithId}`);
    }

    const predictedCut = locateText(row.arabicText, split.matnText);

    const goldIsnadWords = wordCount(row.isnadText);
    const predictedIsnadWords = wordCount(row.arabicText.slice(0, Math.max(0, predictedCut)));
    const overlap = Math.min(goldIsnadWords, predictedIsnadWords);
    const offset = Math.abs(goldIsnadWords - predictedIsnadWords);

    goldWords += goldIsnadWords;
    predictedWords += predictedIsnadWords;
    matchedWords += overlap;
    offsetSum += offset;

    if (predictedCut === row.goldCut) exact += 1;
    if (offset <= TOLERANT_WORDS) tolerant += 1;

    if (predictedCut !== row.goldCut) {
      failures.push({
        hadithId: row.hadithId,
        book: row.book,
        goldCut: row.goldCut,
        predictedCut,
        goldWordIndex: goldIsnadWords,
        predictedWordIndex: predictedIsnadWords,
        goldWindows: windowAround(row.arabicText, row.goldCut),
        predictedWindows: windowAround(row.arabicText, predictedCut),
        reasons: split.reasons,
        confidence: split.confidence,
      });
    }
  }

  const precision = predictedWords === 0 ? 0 : matchedWords / predictedWords;
  const recall = goldWords === 0 ? 0 : matchedWords / goldWords;
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
  const boundaryAccuracy = exact / gold.length;

  const result: SplitEvalResult = {
    records: gold.length,
    boundaryAccuracy: round(boundaryAccuracy),
    exact,
    tolerantAccuracy: round(tolerant / gold.length),
    tolerantExact: tolerant,
    wordPrecision: round(precision),
    wordRecall: round(recall),
    wordF1: round(f1),
    meanWordOffset: round(offsetSum / gold.length, 2),
    threshold: SPLIT_THRESHOLD,
    passed: boundaryAccuracy >= SPLIT_THRESHOLD,
    failures,
  };

  await writeJson(outPath, result);
  return result;
}

/** A few words either side of a cut, so a reviewer can see the disagreement. */
function windowAround(text: string, cut: number, words = 5): string {
  const before = text.slice(0, cut).trim().split(/\s+/).slice(-words).join(' ');
  const after = text.slice(cut).trim().split(/\s+/).slice(0, words).join(' ');
  return `…${before} ⟂ ${after}…`;
}

export function printSplitEval(result: SplitEvalResult, label = 'eval:split'): void {
  console.log(
    `${label} — ${result.records} records, exact ${result.boundaryAccuracy} ` +
      `(${result.exact}/${result.records}), tolerant ±${TOLERANT_WORDS}w ${result.tolerantAccuracy} ` +
      `(${result.tolerantExact}/${result.records}), word P ${result.wordPrecision} ` +
      `R ${result.wordRecall} F1 ${result.wordF1}, mean offset ${result.meanWordOffset} words`,
  );
  console.log(`threshold ${result.threshold} → ${result.passed ? 'PASS' : 'FAIL'}`);
  for (const failure of result.failures.slice(0, 12)) {
    console.log(
      `  ${failure.hadithId} [${failure.reasons.join(',')}] words ${failure.goldWordIndex}→${failure.predictedWordIndex}`,
    );
    console.log(`    gold: ${failure.goldWindows}`);
    console.log(`    pred: ${failure.predictedWindows}`);
  }
  if (result.failures.length > 12) {
    console.log(`  … ${result.failures.length - 12} more in ${paths.evalSplit}`);
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const option = (name: string): string | undefined => {
    const index = args.indexOf(name);
    return index >= 0 ? args[index + 1] : undefined;
  };

  const result = await evalSplit({
    splitsPath: option('--splits'),
    outPath: option('--out'),
  });
  printSplitEval(result, option('--splits') ? `eval:split --splits ${option('--splits')}` : 'eval:split');
  if (!result.passed) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
