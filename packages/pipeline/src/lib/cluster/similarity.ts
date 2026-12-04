/**
 * Text similarity primitives for M4 — matn clustering.
 *
 * Everything here is a **pure function over a normalised key**. No display text
 * enters this module: the caller normalises with `normalizeMatnKey` first and
 * keeps the printed matn aside for the output. See `docs/test-plan-m3-m4.md`
 * §3 (M4.1) and `docs/definitions.md` DEF-04.
 *
 * The fingerprint is a word-shingle set: matn keys are tokenised on spaces, and
 * every `shingleSize` consecutive tokens become one 32-bit FNV-1a hash. Two
 * matns are compared by the Jaccard index of those sets, which is the statistic
 * DEF-04 names — no embeddings, no model, no network (D13: M4 is rules-only).
 */

/** 32-bit FNV-1a. Fast, stable across runs and platforms (no float maths). */
export function hash32(text: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    // hash *= 16777619, kept in 32-bit unsigned space.
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/** Splits a key into its word tokens. Empty tokens are dropped. */
export function keyTokens(key: string): string[] {
  return key.split(' ').filter((token) => token.length > 0);
}

/**
 * Hashes of every distinct word n-gram of `tokens`, sorted ascending and
 * de-duplicated. Sorting is what lets `jaccard` run as one merge pass, and it is
 * also the reason the result is a function of the token sequence only.
 */
export function shingleHashes(tokens: readonly string[], shingleSize = 3): Uint32Array {
  if (tokens.length < shingleSize) return new Uint32Array(0);
  const seen = new Set<number>();
  for (let start = 0; start + shingleSize <= tokens.length; start += 1) {
    seen.add(hash32(tokens.slice(start, start + shingleSize).join('\u0001')));
  }
  return Uint32Array.from([...seen].sort((left, right) => left - right));
}

/** Jaccard index of two sorted-unique hash arrays, via a linear merge. */
export function jaccard(left: Uint32Array, right: Uint32Array): number {
  if (left.length === 0 && right.length === 0) return 1;
  if (left.length === 0 || right.length === 0) return 0;
  let i = 0;
  let j = 0;
  let shared = 0;
  while (i < left.length && j < right.length) {
    const a = left[i] as number;
    const b = right[j] as number;
    if (a === b) {
      shared += 1;
      i += 1;
      j += 1;
    } else if (a < b) i += 1;
    else j += 1;
  }
  const union = left.length + right.length - shared;
  return union === 0 ? 1 : shared / union;
}

/**
 * The `count` smallest hashes of a shingle set — the candidate-generation sketch.
 *
 * With Jaccard ≥ 0.75 two sets share most of their hashes, so they also share
 * most of their smallest ones; indexing these few values is what turns an O(n²)
 * comparison into a handful of lookups per record. The sketch is only a *filter*:
 * every candidate is confirmed with the exact `jaccard` above.
 */
export function bottomHashes(shingles: Uint32Array, count: number): number[] {
  const limit = Math.min(count, shingles.length);
  const out: number[] = [];
  for (let index = 0; index < limit; index += 1) out.push(shingles[index] as number);
  return out;
}

/** Jaccard over distinct word tokens (multiset dropped) — the DEF-04 «shared tokens» check. */
export function tokenJaccard(left: ReadonlySet<string>, right: ReadonlySet<string>): number {
  if (left.size === 0 && right.size === 0) return 1;
  const [small, large] = left.size <= right.size ? [left, right] : [right, left];
  let shared = 0;
  for (const token of small) if (large.has(token)) shared += 1;
  const union = left.size + right.size - shared;
  return union === 0 ? 1 : shared / union;
}

/**
 * Levenshtein distance divided by the longer key length — the «normalised
 * character edit distance» of DEF-04.
 *
 * Bounded on purpose: when the length difference alone already exceeds
 * `maxRatio`, the value returned is `maxRatio + 1` without running the DP. Long
 * matns (up to ~2,000 words) would otherwise dominate the run for a comparison
 * that cannot pass.
 */
export function charEditRatio(left: string, right: string, maxRatio = 0.15): number {
  const longest = Math.max(left.length, right.length);
  if (longest === 0) return 0;
  if (Math.abs(left.length - right.length) / longest > maxRatio) return maxRatio + 1;
  if (left === right) return 0;
  // Two-row Levenshtein; the arrays are reused per call, not per row.
  let previous = new Uint32Array(right.length + 1);
  let current = new Uint32Array(right.length + 1);
  for (let j = 0; j <= right.length; j += 1) previous[j] = j;
  for (let i = 1; i <= left.length; i += 1) {
    current[0] = i;
    const leftChar = left.charCodeAt(i - 1);
    let rowMin = current[0] as number;
    for (let j = 1; j <= right.length; j += 1) {
      const cost = leftChar === right.charCodeAt(j - 1) ? 0 : 1;
      const deletion = (previous[j] as number) + 1;
      const insertion = (current[j - 1] as number) + 1;
      const substitution = (previous[j - 1] as number) + cost;
      const best = Math.min(deletion, insertion, substitution);
      current[j] = best;
      if (best < rowMin) rowMin = best;
    }
    if (rowMin / longest > maxRatio) return maxRatio + 1;
    const swap = previous;
    previous = current;
    current = swap;
  }
  return (previous[right.length] as number) / longest;
}
