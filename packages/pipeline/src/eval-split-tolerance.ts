import { pathToFileURL } from 'node:url';

import { writeJson } from './lib/io';
import { loadGold, round, type GoldRow } from './eval/lib';
import { outDir, paths } from './lib/paths';
import { splitHadith } from './split-isnad';

/**
 * `eval:split-tolerance` — two boundary numbers, not one.
 *
 * `exact` is the cut the gold row records. `tolerant` allows the prediction to
 * sit one word either side, because the gold set itself moves by a word on the
 * «قال»-style connective matters (`bukhari:4` keeps «قال» inside the matn,
 * `bukhari:10` keeps it inside the isnad), and a metric that calls both wrong
 * cannot be raised by improving the model — only by guessing which row the
 * annotator had in mind.
 *
 * Words are counted as tokens that carry at least one Arabic letter, so a lone
 * tatweel «ـ» or a quote mark is not a word. `tolerantRaw` repeats the count on
 * plain whitespace tokens for the reader who wants the strict figure.
 *
 * Gate: tolerant >= 0.97 AND exact >= 0.90. Both numbers are written to the
 * report; a single blended accuracy hides which failure the run has.
 */

export const TOLERANT_THRESHOLD = 0.97;
export const EXACT_THRESHOLD = 0.9;

/** An Arabic letter; the tatweel «ـ» (U+0640) is a mark, not a word. */
const ARABIC_LETTER_ONE = /[\u0621-\u063f\u0641-\u064a]/;

export function countWords(text: string): number {
  let count = 0;
  for (const token of text.split(/\s+/)) {
    if (token.length > 0 && ARABIC_LETTER_ONE.test(token)) count += 1;
  }
  return count;
}

function countRawTokens(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

export interface ToleranceFailure {
  hadithId: string;
  goldCut: number;
  predictedCut: number;
  goldWords: number;
  predictedWords: number;
  wordDistance: number;
  goldWindow: string;
  predictedWindow: string;
  reasons: string[];
}

export interface ToleranceResult {
  source: string;
  records: number;
  exact: number;
  exactAccuracy: number;
  tolerant: number;
  tolerantAccuracy: number;
  tolerantRaw: number;
  tolerantRawAccuracy: number;
  wordPrecision: number;
  wordRecall: number;
  wordF1: number;
  meanWordOffset: number;
  missing: string[];
  nonVerbatim: string[];
  exactThreshold: number;
  tolerantThreshold: number;
  passed: boolean;
  failures: ToleranceFailure[];
}

interface Prediction {
  isnadText: string;
  matnText: string;
  reasons: string[];
}

/** Rules splitter as the predictor. */
function predictWithRules(text: string, row: GoldRow): Prediction {
  const split = splitHadith({
    hadithId: row.hadithId,
    book: row.book,
    refNumber: row.refNumber ?? 1,
    clusterId: 1,
    arabicText: text,
  });
  return { isnadText: split.isnadText, matnText: split.matnText, reasons: split.reasons };
}

async function loadPredictions(path: string, ids: readonly string[]): Promise<Map<string, Prediction>> {
  const { readFile } = await import('node:fs/promises');
  const text = await readFile(path, 'utf8');
  const out = new Map<string, Prediction>();
  for (const line of text.split('\n')) {
    if (line.trim().length === 0) continue;
    const row = JSON.parse(line) as Record<string, unknown>;
    const hadithId = String(row.hadithId ?? '');
    if (!ids.includes(hadithId)) continue;
    out.set(hadithId, {
      isnadText: String(row.isnadText ?? ''),
      matnText: String(row.matnText ?? ''),
      reasons: Array.isArray(row.reasons) ? row.reasons.map(String) : [],
    });
  }
  return out;
}

const ARABIC_LETTER_ONE_AT_CUT = /[\u0621-\u063f\u0641-\u064a]/;

/** Where the predicted cut sits in the source, or null when nothing lines up. */
export function locateCut(source: string, prediction: Prediction): { cut: number; verbatim: boolean } | null {
  const isnad = prediction.isnadText;
  if (isnad.length > 0 && source.startsWith(isnad)) {
    // The splitter trims trailing punctuation and quotes off the isnad («،»,
    // «"»), and the gold set keeps the quote with the isnad — so the cut is the
    // first *letter* after the prefix, and the skipped span is the trim.
    let cut = isnad.length;
    while (cut < source.length && !ARABIC_LETTER_ONE_AT_CUT.test(source[cut] as string)) cut += 1;
    const trimmed = source.slice(isnad.length, cut);
    const remainder = source.slice(cut);
    const verbatim =
      !ARABIC_LETTER_ONE_AT_CUT.test(trimmed) &&
      (remainder.startsWith(prediction.matnText) || prediction.matnText.startsWith(remainder));
    return { cut, verbatim };
  }
  const head = prediction.matnText.split(/\s+/).slice(0, 8).join(' ');
  if (head.length === 0) return null;
  const index = source.indexOf(head);
  if (index < 0) return null;
  return { cut: index, verbatim: false };
}

export async function evalSplitTolerance(options: {
  splitsPath?: string;
  rules?: boolean;
  goldPath?: string;
  outputPath?: string;
} = {}): Promise<ToleranceResult> {
  const gold = await loadGold(options.goldPath ?? paths.goldSet);
  const ids = gold.map((row) => row.hadithId);
  const predictions = options.rules ? null : await loadPredictions(options.splitsPath as string, ids);

  let exact = 0;
  let tolerant = 0;
  let tolerantRaw = 0;
  let goldWordsTotal = 0;
  let predictedWordsTotal = 0;
  let matchedWords = 0;
  let offsetSum = 0;
  const missing: string[] = [];
  const nonVerbatim: string[] = [];
  const failures: ToleranceFailure[] = [];

  for (const row of gold) {
    const source = row.arabicText;
    const prediction = predictions ? predictions.get(row.hadithId) : predictWithRules(source, row);
    const goldWords = countWords(row.isnadText);
    goldWordsTotal += goldWords;

    if (!prediction) {
      missing.push(row.hadithId);
      continue;
    }

    const located = locateCut(source, prediction);
    if (located === null) {
      missing.push(row.hadithId);
      continue;
    }
    if (!located.verbatim) nonVerbatim.push(row.hadithId);

    const predictedWords = countWords(source.slice(0, located.cut));
    const predictedRaw = countRawTokens(source.slice(0, located.cut));
    predictedWordsTotal += predictedWords;
    matchedWords += Math.min(goldWords, predictedWords);
    offsetSum += Math.abs(goldWords - predictedWords);

    const distance = Math.abs(goldWords - predictedWords);
    const isExact = located.cut === row.goldCut;
    const isTolerant = distance <= 1;
    exact += isExact ? 1 : 0;
    tolerant += isTolerant ? 1 : 0;
    tolerantRaw += Math.abs(countRawTokens(row.isnadText) - predictedRaw) <= 1 ? 1 : 0;

    if (!isTolerant) {
      failures.push({
        hadithId: row.hadithId,
        goldCut: row.goldCut,
        predictedCut: located.cut,
        goldWords,
        predictedWords,
        wordDistance: distance,
        goldWindow: windowAround(source, row.goldCut),
        predictedWindow: windowAround(source, located.cut),
        reasons: prediction.reasons,
      });
    }
  }

  const n = gold.length;
  const precision = predictedWordsTotal === 0 ? 0 : matchedWords / predictedWordsTotal;
  const recall = goldWordsTotal === 0 ? 0 : matchedWords / goldWordsTotal;
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
  const tolerantAccuracy = tolerant / n;
  const exactAccuracy = exact / n;

  const result: ToleranceResult = {
    source: options.rules ? 'rules' : (options.splitsPath as string),
    records: n,
    exact,
    exactAccuracy: round(exactAccuracy),
    tolerant,
    tolerantAccuracy: round(tolerantAccuracy),
    tolerantRaw,
    tolerantRawAccuracy: round(tolerantRaw / n),
    wordPrecision: round(precision),
    wordRecall: round(recall),
    wordF1: round(f1),
    meanWordOffset: round(offsetSum / n, 2),
    missing,
    nonVerbatim,
    exactThreshold: EXACT_THRESHOLD,
    tolerantThreshold: TOLERANT_THRESHOLD,
    passed: tolerantAccuracy >= TOLERANT_THRESHOLD && exactAccuracy >= EXACT_THRESHOLD,
    failures,
  };

  await writeJson(options.outputPath ?? `${outDir}/eval-split-tolerance.json`, result);
  return result;
}

function windowAround(text: string, cut: number, words = 6): string {
  const before = text.slice(0, cut).trim().split(/\s+/).slice(-words).join(' ');
  const after = text.slice(cut).trim().split(/\s+/).slice(0, words).join(' ');
  return `…${before} ⟂ ${after}…`;
}

export function printTolerance(result: ToleranceResult): void {
  console.log(
    `eval:split-tolerance [${result.source}] — ${result.records} records\n` +
      `  exact    ${result.exactAccuracy} (${result.exact}/${result.records})  gate ${result.exactThreshold}\n` +
      `  tolerant ${result.tolerantAccuracy} (${result.tolerant}/${result.records})  gate ${result.tolerantThreshold}  (±1 word)\n` +
      `  tolerantRaw ${result.tolerantRawAccuracy} · word P ${result.wordPrecision} R ${result.wordRecall} F1 ${result.wordF1} · mean offset ${result.meanWordOffset}`,
  );
  console.log(`  → ${result.passed ? 'PASS' : 'FAIL'}`);
  if (result.missing.length > 0) console.log(`  missing: ${result.missing.join(', ')}`);
  if (result.nonVerbatim.length > 0) console.log(`  non-verbatim rows: ${result.nonVerbatim.length}`);
  for (const failure of result.failures) {
    console.log(`  ${failure.hadithId} words ${failure.goldWords}→${failure.predictedWords} (dist ${failure.wordDistance})`);
    console.log(`    gold: ${failure.goldWindow}`);
    console.log(`    pred: ${failure.predictedWindow}`);
  }
}

async function main(): Promise<void> {
  const arg = (name: string): string | undefined => {
    const index = process.argv.indexOf(`--${name}`);
    return index >= 0 ? process.argv[index + 1] : undefined;
  };
  const rules = process.argv.includes('--rules');
  const splitsPath = arg('splits');
  if (!rules && !splitsPath) throw new Error('pass --rules or --splits <path>');
  const result = await evalSplitTolerance({
    rules,
    splitsPath,
    outputPath: arg('out'),
  });
  printTolerance(result);
  if (!result.passed) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
