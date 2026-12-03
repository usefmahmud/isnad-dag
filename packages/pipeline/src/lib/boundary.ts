/**
 * Boundary resolution for the LLM stage: offsets in, verbatim slices out.
 *
 * The model is asked for a *hint* (the first words of the matn) plus the
 * character offset where it believes the matn starts. Neither is trusted as
 * text: the hint is located in a normalised view of the source and the cut is
 * taken from the ORIGINAL string, so `isnadText`/`matnText` are always true
 * slices of the source (D4) and the boundary is decided by a search, not by the
 * model's typing.
 *
 * Order of authority:
 * 1. hint located in the source, disambiguated by the offset when it repeats;
 * 2. the raw offset alone, snapped to a word start;
 * 3. legacy text fields (`isnad_text` tail / `matn_text` head), snapped.
 */

import { trimVerbatim } from './arabic';
import { locateFragment, skipSpace, snapCut } from './snap';

export type BoundaryMethod = 'hint' | 'offset' | 'matn_text' | 'isnad_text' | 'none';

export interface ResolvedBoundary {
  /** Character index in the source where the matn starts. */
  cut: number;
  /** Verbatim prefix of the source (may be empty). */
  isnadText: string;
  /** Verbatim suffix of the source (may be empty). */
  matnText: string;
  method: BoundaryMethod;
  problems: string[];
}

export interface BoundaryInput {
  /** First words of the matn, as copied by the model (any vocalisation). */
  hint?: string | null;
  /** Model's character offset of the matn's first character, 0-based. */
  offset?: number | null;
  /** Legacy fields, used only when no hint/offset resolves. */
  matnFallback?: string | null;
  isnadFallback?: string | null;
}

/** Number of words a hint must carry before it is trusted alone. */
const MIN_HINT_WORDS = 3;

function hintWords(hint: string): number {
  return hint.trim().split(/\s+/).filter(Boolean).length;
}

/** Trims whitespace and stray marks, keeping at least one character. */
function tidyCut(source: string, cut: number): number {
  return skipSpace(source, Math.min(Math.max(cut, 0), source.length));
}

export function resolveBoundary(source: string, input: BoundaryInput): ResolvedBoundary {
  const problems: string[] = [];
  const hint = (input.hint ?? '').trim();
  const offset = typeof input.offset === 'number' && Number.isFinite(input.offset) ? input.offset : null;

  let cut: number | null = null;
  let method: BoundaryMethod = 'none';

  if (hint.length > 0 && hintWords(hint) >= MIN_HINT_WORDS) {
    const hit = locateFragment(source, hint, offset === null ? {} : { near: offset });
    if (hit) {
      cut = tidyCut(source, hit.start);
      method = 'hint';
    }
  }

  if (cut === null && offset !== null) {
    const snapped = snapCut(source, offset);
    if (snapped !== null) {
      cut = tidyCut(source, snapped);
      method = 'offset';
    }
  }

  if (cut === null && input.matnFallback && input.matnFallback.trim().length > 0) {
    const hit = locateFragment(source, input.matnFallback, { minCoverage: 0.8 });
    if (hit) {
      cut = tidyCut(source, hit.start);
      method = 'matn_text';
    }
  }

  if (cut === null && input.isnadFallback && input.isnadFallback.trim().length > 0) {
    // The isnad's last words end where the matn begins.
    const hit = locateFragment(source, input.isnadFallback, { minCoverage: 0.8 });
    if (hit) {
      cut = tidyCut(source, hit.end);
      method = 'isnad_text';
    }
  }

  if (cut === null) {
    problems.push('boundary not located in the source');
    return { cut: 0, isnadText: '', matnText: trimVerbatim(source), method, problems };
  }

  if (cut <= 0) problems.push('empty isnad');
  if (cut >= source.length) problems.push('empty matn');

  return {
    cut,
    isnadText: trimVerbatim(source.slice(0, cut)),
    matnText: trimVerbatim(source.slice(cut)),
    method,
    problems,
  };
}
