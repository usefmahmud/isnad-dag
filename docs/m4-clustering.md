# M4 — matn clustering (rules only)

Stage `cluster:matns` (`packages/pipeline/src/cluster-matns.ts`) writes
`data/out/clusters.json`; `eval:clusters` (`packages/pipeline/src/eval-clusters.ts`)
measures it. No model runs in either stage — the manifest records `llmCalls: 0`
and the M4 gate reads that field (D13).

## Method

1. **Key.** `normalizeMatnKey(matnText)` — orthography only (harakat, tatweel,
   alef/ya/ta-marbuta, punctuation, whitespace). No stemming, no stop words, no
   digit change: two matns that differ in a number are not the same matn.
2. **Fingerprint.** Word 3-shingles, FNV-1a 32-bit, de-duplicated and sorted
   (`lib/cluster/similarity.ts`). Similarity is the Jaccard index of those sets.
3. **Partition** (`lib/cluster/assemble.ts`).
   - Exact-key groups are seeded first and never split — this is what makes
     «identical matns cluster 100%» a structural property, not a tuned result.
   - Every remaining record, longest first, joins the cluster whose
     **representative** it is closest to when shingle Jaccard ≥ 0.75 **and** the
     token-set Jaccard ≥ 0.5 (the «confirm by shared tokens» check). Reference
     linkage, not single linkage: `minJaccard` stays true for every member.
   - Candidates come from an inverted index over each cluster's 24 smallest
     shingle hashes, so the run is a handful of lookups per record, not O(n²).
   - Matns with fewer than 4 tokens are never fuzzy-joined: too little signal.
4. **Labels** (D23, below): `identical` = one key in the cluster; `near` =
   min Jaccard ≥ 0.90 and normalised character edit distance ≤ 0.15; `variant` =
   min Jaccard in [0.75, 0.90).
5. **Counts** (DEF-06/DEF-07): `pathCount` is the number of distinct ordered
   narrator-name sequences among the members' chains, `numberCount` counts
   distinct `(book, refLabel)` pairs (`refNumber` alone collides: `402` and
   `402.2`), `bookCount` is 1..2. Every count ships with the ids it came from.

## Measured — run of 2026-12-04 on `feat/m4-clusters`

Inputs: `data/out/split.jsonl` (14,931 records) and `data/out/chains-llm.jsonl`
(21,387 chains), both M2 artifacts.

| metric | value | denominator |
|---|---|---|
| records clustered | 14,918 | 14,931 (13 excluded: matn normalises to an empty key, printed «—») |
| clusters | 13,657 | 14,918 records |
| of which identical / near / variant | 13,476 / 16 / 165 | 13,657 clusters |
| singletons | 12,866 (120 of them short) | 13,657 clusters |
| largest cluster | 110 records | — |
| mean members / paths | 1.092 / 1.508 | per cluster |
| **identical gate** | **633 / 633 groups = 100.0%** | 1,707 records inside those groups, whole corpus |
| seeded sample (seed 20261204) | 100 records (50 bukhari, 50 muslim), 1 identical group, intact | — |
| counts recomputed | number 13,657/13,657 · books 13,657/13,657 · paths 13,657/13,657 · labels 13,657/13,657 | per cluster |
| partition digest | `cb1449ea3693fe0460ca864483ca1bacdf4c4bf935205bd392916a0623d0d224` | rerun produces the same value |
| grading-vocabulary hits | 0 | schema, M4 modules, cluster metadata (printed matn excluded, see below) |
| runtime | ~25 s | 14,918 records, single process |

`eval:clusters` exits 0 on this state; the artifact is
`data/out/eval-clusters.json`.

## What the numbers do not claim

- **No hand audit yet.** The test plan's G-CLUST (`data/gold/cluster-audit-v1.json`,
  100 hadiths with a hand-built partition) cannot be compared: no reviewer is
  named (Q3). The mechanical identical gate above is 100% by construction and
  verified independently from the shipped file, but it is not a substitute for
  the hand audit, and the report marks the gold comparison `unverified`.
- **`variant` is a wording level, not a meaning level.** With D13 there is no
  embedding, so a pair that loses a clause (Jaccard 0.59 in the fixture) is *not*
  merged. That is the published threshold doing its job — see D23.
- **The grading scan skips the printed matn.** «حكم» occurs 193 times in the
  source matns as an ordinary Arabic word; scanning verbatim text would fail
  every run for a reason unrelated to this project. The scan covers everything
  the pipeline authored: the Zod schema, the M4 modules, and the cluster
  metadata (labels, counts, ids, paths).
- **The 6 `no_isnad` records** have no chain row: their `pathCount` is 0 and they
  are still counted as members (they are not dropped from the partition).

## Reproduce

```bash
ISNAD_DATA_DIR=<repo>/data pnpm --filter @isnad/pipeline exec tsx src/cluster-matns.ts
ISNAD_DATA_DIR=<repo>/data pnpm --filter @isnad/pipeline exec tsx src/eval-clusters.ts
```

Both are idempotent: the stage reuses its output when the input hashes and params
match (`lib/cluster/json-stage.ts`), and `--force` recomputes it.
