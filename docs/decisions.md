# Decisions

Decisions taken so far, and the questions that are deliberately left to the owner.
Add an entry whenever a choice would be expensive to reverse.

## Taken

### D1 — No database in M0 and M1
Stages read and write JSONL under `data/out/`. Postgres + pgvector enters only at
**M3**, and only after the owner approves running a new container.

*Why:* the vertical slice must be reviewable before infrastructure decisions are
made; JSONL keeps every stage idempotent and diffable.

### D2 — One reference numbering per book, two stored numbers
See `definitions.md`. Every record keeps `ref_number` (reference sequence) and
`source_number` (dataset sequence).

### D3 — Separate cluster per Companion, `shahid` relation between clusters
Same matn from a different Companion is **not** merged; a `cluster_relations`
row of kind `shahid` links them.

*Why:* merging across Companions destroys the evidence the tool is supposed to
present. Reversible later if the owner disagrees.

### D4 — Verbatim names only during extraction
The extraction stage never normalises, corrects or "fixes" a narrator name. It
copies what the text says. Resolution to narrator ids is a separate, constrained
stage (M3). This is the main defence against hallucinated narrators.

### D5 — LLM provider: the team's local router
Pipeline LLM calls go through the local router already used by the team; no API
keys are committed. Structured output is enforced with the shared Zod schema.

### D6 — Source data: `fawazahmed0/hadith-api`
Unlicense (public domain), Arabic with tashkeel, and it carries both required
numberings (Bukhari `1..7563`, Muslim `1..3033` decimal). Pinned to the `@1`
release.

*Caveat, recorded honestly:* the underlying text provenance is not documented by
the dataset owner, and `sunnah.com` forbids scraping and mass reproduction. This
is a **terms-of-service risk**, not a license violation. See `data-sources.md`.

### D7 — The tool never grades hadiths
No authenticity judgment anywhere: not in prompts, not in the schema, not in the
UI. Uncertainty is surfaced (`needs_review`, confidence), never resolved by the
tool.

### D8 — English on GitHub
Code, documentation, issues and commit messages are in English; the Arabic
domain vocabulary stays in the data and in the UI.

### D9 — `max_completion_tokens` style budgets are irrelevant here
Nothing about this project depends on the Apple model toolchain; the pipeline
uses the team router. (Recorded only so nobody imports assumptions from `fmkit`.)

## Taken in M1

### D10 — Madar is out-degree ≥ 2 in the rendered graph
The DAG is drawn with the Prophet ﷺ at the top, so a cluster's routes are
identical *above* the pivot and branch *below* it. Counting in-degree at the
pivot does not work: edge merging collapses the repeated «النبي → أبو هريرة»
edges of a four-path cluster into one. A node is therefore marked `isMadar` when
its out-degree is ≥ 2 (the Prophet excluded).

*Reversible:* it is one function in `build-graph.ts`; the field already exists in
the graph contract.

### D11 — `raw_name` keeps its tashkeel; matching uses a separate normalised form
D4 says verbatim, and the dataset is fully vocalised, so `raw_name` is a slice of
the original text including harakat («الْحُمَيْدِيُّ عَبْدُ اللَّهِ بْنُ
الزُّبَيْرِ»). The narrator table stores the normalised form it matches on
(diacritics stripped, alef unified, punctuation dropped) and a readable
`canonicalName`. Nothing ever rewrites `raw_name`.

### D12 — M1 `extract-chain` is rules plus reviewed corrections, no LLM
The stage ships a deterministic segmenter (`packages/pipeline/src/lib/segment.ts`)
and applies `data/curated/chain-overrides.json` where the rules cannot parse the
text. An override is marked `origin: 'manual'` and carries a reason, so a
reviewer can always separate rules output from a hand decision. If a record is
flagged and has no override, the stage **fails** instead of writing a chain it
cannot justify. The LLM pass arrives in M2, on top of this baseline.

## Taken for M3 / M4 (owner direction, 2026-12-04)

### D13 — M4 is rules and thresholds only; no LLM
Matn clustering (`M4`) contains **zero** model calls. Normalization, fingerprints,
the fitted cosine threshold, agglomerative/HDBSCAN clustering, the representative
(medoid) and the `shahid` builder are all deterministic code over stored vectors.

*Why:* a cluster boundary is an assertion about the text that a reader will see
and that an auditor must be able to reproduce. An LLM makes the same input produce
different clusters on different days, cannot be diffed, and invites exactly the
kind of "this one feels close" judgment D7 forbids. Embeddings are allowed — they
are a fixed function of the text, versioned and cached; the *decision* over them
is arithmetic.

*Consequences, and how they are enforced:*
- `packages/pipeline` M4 stages import no LLM client; the run manifest contains
  `llm_calls: 0` for every M4 stage, asserted in CI.
- Tuning is by measurement (precision/recall on the gold sample), not by prompt.
- An LLM is admitted only in M3 tier 3 (D14), where its output is a *candidate
  with a reason*, and only ever below the auto-accept band.

*Reversible:* yes — but only with a new decision entry and a new measurement,
never as an implementation detail.

### D14 — Three-tier matching in M3, with a hard auto-accept band
Every chain link is resolved through three tiers, in order, each one narrowing the
set and none of them allowed to skip ahead:

1. **Tier 1 — exact index.** `normalizeNameKey(raw_name)` looked up in the alias
   index (`M3-03`). A single hit at full identity (canonical name or a known
   alias form) is accepted with `decision_method: exact`. No fuzziness here: an
   exact tier that fuzzes is not an exact tier.
2. **Tier 2 — constrained candidates.** Bounded fuzzy candidates (`M3-04`,
   edit distance `<= 2` plus token-set match, cap 100) filtered by the shaykh
   graph and by tabaqa/death plausibility (`M3-05`, DEF-02). Survivors are scored.
   A single surviving candidate above the band is accepted with
   `decision_method: constraint`. Several survivors go to tier 3.
3. **Tier 3 — LLM disambiguation.** Only for the survivors, only with context
   (neighbouring resolved narrators + dates), only through the team router (D5),
   and only to produce an ordered candidate list **with a written reason**. Its
   output cannot raise confidence above the arithmetic ceiling computed in tier 2.
   Agreement between tiers is not confirmation; disagreement is `needs_review`
   with reason `llm_disagreement`.

The band (DEF-03): `confidence >= 0.90` → auto-accept. `confidence < 0.90` →
`needs_review = true` with a reason from the closed enum, and the link is shown
flagged, never hidden and never guessed. This replaces the `0.80` figure in
PLAN.md §5 M3 and the first draft of `#17`.

*Why this order:* the cheap, auditable tiers take everything they can prove, so
the expensive and least reproducible tier (3) only sees a small residue and can
never contaminate a decision the rules already settled. It also means the linker
still runs, end to end, with the LLM disabled — which is the only way tier 2's
contribution can ever be measured.

## Open — owner input required

### Q1 — Repository visibility
Public for now. If the source-text licensing review (D6 caveat) concludes the
text cannot be redistributed, the dataset must live outside the repo and the repo
stays code-only, or goes private.

### Q2 — Postgres + pgvector at M3
Needs an explicit yes before a new container is run, plus a port and a volume
location.

### Q3 — Gold set reviewer
The plan requires a qualified human to review the gold set before it is treated
as ground truth. Who?

### Q4 — Cluster titles
LLM-generated titles need review; the plan allows either an owner review pass or
a "no titles until reviewed" rule. Default proposed: generate, mark
`needs_review`, hide from the public list until reviewed.
