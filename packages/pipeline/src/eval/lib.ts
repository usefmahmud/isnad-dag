import { readFile } from 'node:fs/promises';

import { type GoldRecord, GoldRecordSchema } from '@isnad/shared';

/**
 * Shared helpers for the M2 evaluation scripts.
 *
 * The gold file is JSONL of hand-built `GoldRecord` rows; nothing here writes
 * to it. `eval:*` are the only readers, which is why a grep over the runtime
 * stages can prove they never see the answers (issue M2-06 acceptance).
 */

export interface GoldRow extends GoldRecord {
  /** Index in the source string where the matn starts. */
  goldCut: number;
}

export async function loadGold(path: string): Promise<GoldRow[]> {
  const text = await readFile(path, 'utf8');
  const rows: GoldRow[] = [];
  text.split('\n').forEach((line, index) => {
    if (line.trim().length === 0) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (error) {
      throw new Error(`${path}:${index + 1} is not valid JSON — ${String(error)}`);
    }
    const record = GoldRecordSchema.parse(parsed);
    const cut = locateMatn(record);
    if (cut < 0) {
      throw new Error(
        `${record.hadithId}: matnText is not a suffix of arabicText — the gold row is broken`,
      );
    }
    rows.push({ ...record, goldCut: cut });
  });
  return rows;
}

/** Character offset of the matn inside the source text. */
export function locateMatn(record: GoldRecord): number {
  const { arabicText, matnText } = record;
  if (!arabicText.endsWith(matnText)) return -1;
  return arabicText.length - matnText.length;
}

const BIDI_SET = '\\u200e\\u200f\\u061c\\u202a-\\u202e\\u2066-\\u2069\\ufeff';
const DIACRITICS = new RegExp(`[\\u0610-\\u061a\\u064b-\\u065f\\u0670\\u06d6-\\u06ed\\u0640${BIDI_SET}]`, 'g');
const PUNCTUATION = /[\u060c\u061b\u061f.,:;!?()[\]{}"'«»\u2013\u2014\u2026|/\\-]/g;
const DIACRITIC_ONE = new RegExp(`[\\u0610-\\u061a\\u064b-\\u065f\\u0670\\u06d6-\\u06ed\\u0640${BIDI_SET}]`);
const PUNCTUATION_ONE = /[\u060c\u061b\u061f.,:;!?()[\]{}"'«»\u2013\u2014\u2026|/\\-]/;

/** Matching view of a string: no diacritics, unified letters, spaces collapsed. */
function matchView(text: string): string {
  return text
    .replace(DIACRITICS, '')
    .replace(/[\u0622\u0623\u0625\u0671]/g, '\u0627')
    .replace(/\u0649/g, '\u064a')
    .replace(/\u0629/g, '\u0647')
    .replace(/[\u0624\u0626\u0621]/g, '')
    .replace(PUNCTUATION, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Finds where a snippet starts in the source text, ignoring diacritics and
 * punctuation differences. The pipeline is allowed to trim quotes and stray
 * marks, so an exact `indexOf` is the wrong tool — the question is *where the
 * boundary is*, not whether the strings are byte-equal.
 *
 * Returns -1 when the first eight words of the snippet cannot be found.
 */
export function locateText(arabicText: string, snippet: string): number {
  const needle = matchView(snippet).split(' ').slice(0, 8).join(' ');
  if (needle.length === 0) return -1;

  const build = (text: string): { view: string; map: number[] } => {
    const chars: string[] = [];
    const map: number[] = [];
    let lastSpace = false;
    for (let i = 0; i < text.length; i += 1) {
      let ch = text[i] as string;
      if (DIACRITIC_ONE.test(ch)) continue;
      if (/[\u0622\u0623\u0625\u0671]/.test(ch)) ch = '\u0627';
      else if (ch === '\u0649') ch = '\u064a';
      else if (ch === '\u0629') ch = '\u0647';
      else if (/[\u0624\u0626\u0621]/.test(ch)) continue;
      else if (PUNCTUATION_ONE.test(ch)) ch = ' ';
      if (ch === ' ') {
        if (lastSpace) continue;
        lastSpace = true;
      } else {
        lastSpace = false;
      }
      chars.push(ch);
      map.push(i);
    }
    return { view: chars.join(''), map };
  };

  const { view, map } = build(arabicText);
  const position = view.indexOf(needle);
  if (position < 0) return -1;
  return map[position] ?? -1;
}

export interface Scores {
  precision: number;
  recall: number;
  f1: number;
  matched: number;
  predicted: number;
  gold: number;
}

export function score(matched: number, predicted: number, gold: number): Scores {
  const precision = predicted === 0 ? 0 : matched / predicted;
  const recall = gold === 0 ? 0 : matched / gold;
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
  return {
    precision: round(precision),
    recall: round(recall),
    f1: round(f1),
    matched,
    predicted,
    gold,
  };
}

export function round(value: number, digits = 4): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** Longest common subsequence of two arrays, used to align links. */
export function lcs<T>(left: readonly T[], right: readonly T[]): T[] {
  const table: number[][] = Array.from({ length: left.length + 1 }, () =>
    new Array<number>(right.length + 1).fill(0),
  );
  for (let i = 1; i <= left.length; i += 1) {
    for (let j = 1; j <= right.length; j += 1) {
      table[i]![j] =
        left[i - 1] === right[j - 1]
          ? table[i - 1]![j - 1]! + 1
          : Math.max(table[i - 1]![j]!, table[i]![j - 1]!);
    }
  }
  const out: T[] = [];
  let i = left.length;
  let j = right.length;
  while (i > 0 && j > 0) {
    if (left[i - 1] === right[j - 1]) {
      out.push(left[i - 1] as T);
      i -= 1;
      j -= 1;
    } else if (table[i - 1]![j]! >= table[i]![j - 1]!) {
      i -= 1;
    } else {
      j -= 1;
    }
  }
  return out.reverse();
}

export function percentile(values: readonly number[], fraction: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.floor(fraction * (sorted.length - 1)));
  return sorted[index] as number;
}
