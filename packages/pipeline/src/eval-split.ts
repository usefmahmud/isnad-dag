import { pathToFileURL } from 'node:url';

import { writeJson } from './lib/io';
import { loadGold, locateText, round } from './eval/lib';
import { paths } from './lib/paths';
import { splitHadith } from './split-isnad';

/**
 * `eval:split` — boundary accuracy of the rules splitter against the gold set.
 *
 * Two numbers matter:
 * - `boundaryAccuracy`: the predicted cut is exactly the gold cut (whitespace
 *   trimmed). This is the acceptance gate (>= 0.97).
 * - word precision/recall: how many words of the isnad land on the right side.
 *   A cut one word early is a boundary miss but a tiny word error, so both are
 *   reported instead of hiding one behind the other.
 */

export const SPLIT_THRESHOLD = 0.97;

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
  boundaryAccuracy: number;
  exact: number;
  wordPrecision: number;
  wordRecall: number;
  wordF1: number;
  meanWordOffset: number;
  threshold: number;
  passed: boolean;
  failures: Failure[];
}

function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

export async function evalSplit(goldPath = paths.goldSet): Promise<SplitEvalResult> {
  const gold = await loadGold(goldPath);
  let exact = 0;
  let goldWords = 0;
  let predictedWords = 0;
  let matchedWords = 0;
  let offsetSum = 0;
  const failures: Failure[] = [];

  for (const row of gold) {
    const split = splitHadith({
      hadithId: row.hadithId,
      book: row.book,
      refNumber: row.refNumber ?? 1,
      // Eval does not cluster; the M1 contract still wants a positive id.
      clusterId: 1,
      arabicText: row.arabicText,
    });

    const predictedCut = locateText(row.arabicText, split.matnText);

    const goldIsnadWords = wordCount(row.isnadText);
    const predictedIsnadWords = wordCount(row.arabicText.slice(0, Math.max(0, predictedCut)));
    const overlap = Math.min(goldIsnadWords, predictedIsnadWords);

    goldWords += goldIsnadWords;
    predictedWords += predictedIsnadWords;
    matchedWords += overlap;
    offsetSum += Math.abs(goldIsnadWords - predictedIsnadWords);

    if (predictedCut === row.goldCut) {
      exact += 1;
    } else {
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
    wordPrecision: round(precision),
    wordRecall: round(recall),
    wordF1: round(f1),
    meanWordOffset: round(offsetSum / gold.length, 2),
    threshold: SPLIT_THRESHOLD,
    passed: boundaryAccuracy >= SPLIT_THRESHOLD,
    failures,
  };

  await writeJson(paths.evalSplit, result);
  return result;
}

/** A few words either side of a cut, so a reviewer can see the disagreement. */
function windowAround(text: string, cut: number, words = 5): string {
  const before = text.slice(0, cut).trim().split(/\s+/).slice(-words).join(' ');
  const after = text.slice(cut).trim().split(/\s+/).slice(0, words).join(' ');
  return `…${before} ⟂ ${after}…`;
}

export function printSplitEval(result: SplitEvalResult): void {
  console.log(
    `eval:split — ${result.records} records, boundary ${result.boundaryAccuracy} ` +
      `(${result.exact}/${result.records}), word P ${result.wordPrecision} ` +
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
  const result = await evalSplit();
  printSplitEval(result);
  if (!result.passed) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
