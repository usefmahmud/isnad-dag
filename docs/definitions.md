# Definitions

Working vocabulary for this project. Precision matters here more than anywhere
else: two different readings of "chain" produce two incompatible graphs.

## Hadith record
One hadith as it appears under one number in one book. A record carries its
Arabic text as printed, split into `isnad_text` and `matn_text`, and the two
numbering fields described below.

## Reference numbering
- **Bukhari**: `1..7563`, the Fath al-Bari / Zuhair Nasir numbering. The Zuhair
  Nasir edition reproduces the Sulṭāniyya print *with Muhammad Fuad Abd al-Baqi's
  numbering added*, so these two names refer to the same sequence.
- **Muslim**: `1..3033` in Muhammad Fuad Abd al-Baqi's numbering, with decimal
  suffixes (`.01`, `.02`, …) for combined paths.
- Every record stores **two** numbers: `ref_number` (the reference sequence
  above) and `source_number` (whatever the ingested dataset uses). Storing only
  one silently mixes, for example, Dar al-Salam's 7563 numbers for Muslim with
  Abd al-Baqi's 3033.

## Chain (طريق)
One ordered series of narrators conveying the hadith. A single hadith record may
have several chains.

- **main** — a plain connected chain from the compiler's shaykh to the Companion.
- **tahwil (ح)** — a "conversion": the isnad splits into two or more branches
  that share the remaining (earlier) part. Each branch is its own chain; the
  shared tail is repeated in each so chains stay self-contained.
- **muallaq** — "hanging": the beginning of the isnad (nearest the compiler) is
  omitted. Links start from the first named narrator.
- **mursal** — a Successor (tabi'i) narrates directly from the Prophet ﷺ with no
  Companion in between.

## Chain link
One narrator slot inside a chain, holding the **verbatim name as written**
(`raw_name`, never normalised in place), the transmission term that introduced
him (`حدثنا`, `أخبرنا`, `عن`, `سمعت`, …), the resolved narrator id once entity
resolution runs, a confidence, and a `needs_review` flag.

Position order: position 0 is the compiler's shaykh; the last position is the
narrator closest to the Prophet ﷺ.

## Matn cluster
A set of hadith records whose matn (the text after the isnad) conveys the same
material, sharing the same Companion.

- **Default decision (see decisions.md D3):** the same matn narrated by a
  *different* Companion forms a **separate cluster**, linked to the original by a
  *shahid* (شاهد) relation rather than merged. Merging across Companions would
  erase the very differences the tool exists to show.

## Shahid / mutabi'
- **Shahid (شاهد)**: a hadith from a different Companion supporting the same
  meaning. Modelled as a relation between clusters, not as a shared cluster.
- **Mutabi' (متابع)**: a parallel chain meeting the original at a narrator below
  the Companion. In the graph this is simply a branch that merges into a shared
  node.

## Madar (مدار الحديث)
The narrator at which the paths of a cluster converge — the pivot every route
passes through. In the DAG, a node whose in-degree (or out-degree, depending on
direction) is ≥ 2 at cluster level. Marked `isMadar` in the graph response.

## Graph direction
Root = the Prophet ﷺ at the top; edges flow **downwards** through time to the
compiler's shaykh, and the compiler (Bukhari or Muslim) is the terminal node.
Notice this is the reverse of how the text is written: the reader starts at the
compiler and climbs, the graph starts at the Prophet and descends.

## The graph is a DAG, not a tree
The same narrator is **one node** however many paths pass through him. If a
cycle appears, the cause is almost always an entity-resolution error, not real
history: record it as a data error and stop.

---

# Binding definitions for M3 and M4

These definitions are normative. Tickets cite them by id (`DEF-01` …), and an
acceptance criterion that uses one of these words means *exactly* what is
written here — not the reading a developer finds convenient. If a definition has
to change, it changes here first, in a commit, and the tickets that cite it are
updated in the same change.

## DEF-01 — Narrator identity (هوية الراوي)
A narrator identity is **one historical person**, represented by one
`narrator_id`. A name string — `raw_name`, alias, kunya, nisba, laqab — is
*evidence about* an identity; it is never the identity itself. Two strings denote
the same narrator only when the resolver says so with a recorded
`decision_method` and a confidence.

Rules:
- Every merge or split is appended to `narrator_merge_log` as
  `{op: merge|split, from_ids[], to_id, method, confidence, actor, timestamp_h,
  reason}`. A change to identity without a log row is a bug, not a shortcut.
- The log is append-only and replayable: the registry must be reconstructible
  from the ingestion output plus the log.
- A merge is reversible from the log alone. Any merge that cannot be reversed is
  illegal.
- `narrator_id` is stable across runs. Ids are never recycled or renumbered.

*Measured:* count(`narrator_merge_log` rows) == count(merge/split operations in
the run manifest); 0 `narrator_id`s referenced by a link that are absent from the
registry.

## DEF-02 — Tabaqa (الطبقة)
The generation layer a narrator belongs to, taken **from the rijal source entry**
(Taqrib al-Tahdhib), never inferred from a chain position. Numbering follows the
source: tabaqa 1 = the Companions, higher numbers = later generations.

- Where the source is silent, `tabaqa` is `null`. The constraint filter then
  records `tabaqa_unknown` and does not invent a value.
- Plausibility rule used by the filter (`M3-05`): a teacher's tabaqa number must
  be `<=` the student's, and a Companion (`is_companion = true`, tabaqa 1) can
  never be the student of a non-Companion.
- `is_companion` is read from the source, not derived from tabaqa alone; the two
  are cross-checked and any disagreement is reported, not silently fixed.

## DEF-03 — needs_review (مراجعة بشرية مطلوبة)
A decision the pipeline **refuses to make**. It is a hard state, not a hint:

```
needs_review = true  <=>  at least one of:
  (a) confidence < 0.90                       (AUTO-ACCEPT_BAND)
  (b) top two candidates within 0.05 of each other
  (c) a constraint in DEF-02 contradicts every candidate
  (d) no candidate was generated              (reason = no_candidate)
  (e) rules and LLM tiers disagree            (reason = llm_disagreement)
```

A `needs_review` link must carry: `reason` from the closed enum
`{low_confidence, ambiguous_candidates, constraint_conflict, no_candidate,
llm_disagreement}`, a non-empty `candidates[]` except for `no_candidate`, and a
stable `review_id`.

Obligations:
- **0** rows may satisfy `confidence < 0.90 AND needs_review = false`. This is an
  assertion in the linker stage, not a report line.
- Consumers (API, UI) must render the flag; `eval` must count it. A flagged link
  that is invisible to the reader is a defect.
- `needs_review` is never cleared by the pipeline itself — only by a review
  decision, which is logged like a merge (DEF-01).
- The auto-accept band is `confidence >= 0.90`. This supersedes the `0.80` band
  written in PLAN.md §5 M3 and in the first draft of `#17`.

## DEF-04 — Similarity levels: identical / near / variant
Similarity is computed on the **matn only**, on normalization keys, and it never
mutates display text. The three classes are ordered and mutually exclusive —
every compared pair receives exactly one:

| class | test | meaning |
|---|---|---|
| **identical** | `normalizeMatnKey(a) == normalizeMatnKey(b)` | character-equal on the key: tashkeel, tatweel, punctuation removed, whitespace collapsed, alif/ya/ta-marbuta unified, digits normalized. Same text, any isnad. |
| **near** | not identical **and** token-multiset Jaccard `>= 0.90` **and** normalized character edit distance `<= 0.15` | same wording: a dropped connective, an added honorific, a clitic or spelling variance. |
| **variant** | token Jaccard `< 0.90` **and** matn embedding cosine `>= τ` | same event in different words, same Companion. `τ` is the fitted cluster threshold (`M4-03`), recorded in the run manifest. |

Anything below `variant` is **not the same matn**: separate cluster, optionally
connected by a `shahid` relation (D3). A pair is never described as "similar"
without naming its class.

*Measured:* on the 100-hadith gold sample the classifier's class agrees with the
reviewer's class for `>= 95%` of positive pairs; disagreements are listed with
their cause (threshold / normalization / lang variant / isnad remnant).

## DEF-05 — Madar (مدار الحديث)
The convergence point of a cluster's paths. Formally, for a cluster `C`:

```
madar(C) = { n : paths_through(n) == path_count(C) }  minus  {Prophet, Companion, compiler}
          , and empty when path_count(C) == 1
```

Every member of `madar(C)` is marked `isMadar` in the graph response (consistent
with D10: out-degree `>= 2` once the Prophet is excluded). `madar_primary` is the
member with the largest out-degree; ties break to the node **closest to the
Companion**. A cluster with `path_count == 1` has no madar and the API says so
explicitly rather than returning a convenient node.

*Measured:* for every golden cluster, `madar(C)` recomputed from the rendered
graph equals `madar(C)` recomputed from `chains-linked.jsonl` — node-set equality,
not size equality.

## DEF-06 — Tarīq / path (طريق)
One ordered narrator series from the Prophet ﷺ to the compiler, self-contained:
no shared tail is referenced, the shared part is repeated in every branch (this is
what makes tahwil (`ح`) produce N paths rather than N fragments).

- `path_count(cluster)` counts **distinct ordered `narrator_id` sequences**.
- Two chains that differ only in `raw_name` spelling but resolve to the same id
  sequence are **one** path; both raw forms are kept on it.
- A path containing an unresolved link is still a path: it is counted, and it is
  flagged (`needs_review`) — never dropped and never silently repaired.
- `matched`/`mutabi'` is not a path kind; it is a merge in the DAG, i.e. two
  paths that meet at a shared narrator.

## DEF-07 — Cluster counts (طرق · كتب · أرقام)
For every M4 cluster, three counts are computed and stored, never estimated:

| field | definition | assertion |
|---|---|---|
| `path_count` | DEF-06 over all members | equals the graph node/edge recomputation |
| `book_count` | distinct books among members (`bukhari`, `muslim`) | `1 <= book_count <= 2` |
| `number_count` | distinct `(book, ref_number)` pairs among members | `== member_count`; a mismatch is a data bug to report, not to round |

Each count ships with the ids it was computed from, so a reviewer can recount by
hand. `number_count` never counts `source_number` — that field belongs to the
dataset, not the reference (see D2).

## DEF-08 — Coverage of narrator slots (تغطية حلقات الرواة)
`coverage = auto_accepted_links / total_links`, measured over the full corpus of
both books, where `auto_accepted` means `narrator_id != null AND confidence >=
0.90 AND needs_review = false`.

- `needs_review` links are **not** counted as resolved. Coverage that mixes them
  in is invalid.
- `no_candidate` links count in the denominator and in neither numerator.
- The report prints numerator, denominator, the needs_review rate and the
  per-book split; a percentage without its denominator is not a measurement.

### Chain coverage (تغطية الأسانيد)
`chain_coverage = auto_accepted_chains / total_chains`, over the same corpus.
`total_chains` is every chain in `data/out/chains-llm.jsonl` — **21,387** on the
M3 baseline — and a chain is `auto_accepted` only when **every** link in it is
auto-accepted by the definition above. One flagged link is enough to leave the
chain in the denominator and out of the numerator; the report prints its flagged
links and their reasons.

Chain coverage answers "how much of the corpus is safe to graph"; link coverage
answers "how much of the evidence is resolved". Both are printed side by side,
never one instead of the other, and the milestone gate is stated on both.
