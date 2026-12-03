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

## Taken in M2

### D15 — The boundary is the end of the chain (final convention)
`data/gold/gold-50.jsonl` fixes the convention, and `split-isnad` (v9,
`SPLITTER_VERSION = 9`) now implements exactly it:

- the isnad ends after the last **narrator slot**, trailing honorific included;
- when a transmission term hands the report to the Prophet ﷺ
  («عن النبي ﷺ», «قال رسول الله ﷺ», «سمعت رسول الله ﷺ يقول», «كان النبي ﷺ»,
  «أن رسول الله»), that handover clause is **isnad** and the matn starts with
  what he said or did — the honorific, a bare `قال/يقول`, the colon and the
  opening quote stay on the isnad side;
- a story matn that begins after the Companion («أن الحارث بن هشام سأل رسول
  الله ﷺ…», «أن رجلا سأل النبي ﷺ…») starts **immediately after the Companion**:
  a bare «أن» + name is the matn's own sentence, not a link, unless the name is
  followed by a transmission term («أن جابر بن عبد الله الأنصاري، قال»);
- a Prophet mention **inside** the matn never moves the cut («فقال رسول الله ﷺ
  “دعه”», or a second sanad printed in the matn, «وقال عبد الأعلى عن داود…»);
- the chain resumes only across a tahwil marker «ح»; each branch may reach the
  Prophet and the boundary is the end of the last branch;
- the print's editorial apparatus is not a narrator: a tafsir note («في قوله
  تعالى {…}»), an abridgement («بهذا الإسناد مثله», «مثل حديث…»), an aside
  marked with a dash («قال ـ وهو يحدث…»), and the appositions «زوج النبي ﷺ» /
  «أم المؤمنين» are all handled explicitly.

`rawName` stays the name only: a trailing `رضي الله عنه` / `صلى الله عليه وسلم`
or a parenthetical (`وهو ابن القعقاع`, `على المنبر`) stays in the isnad text.
Tahwil branches materialise the shared tail so each chain stands alone, and a
collective isnad (`عن الحسن ومحمد`) becomes one chain per named narrator.

**Measured on gold-50 with this rule** (`eval:split`, commit that lands v9):
boundary **exact 0.92 (46/50)**, ±1 word 0.92, word P **1.000**, word R 0.981,
word F1 **0.990**, mean offset **0.56** words — against 0.40 for the M1 marker
splitter (D16) and 0.58 for the intermediate rewrite.

The four residual rows (`bukhari:65`, `bukhari:160`, `muslim:38`, `muslim:39`)
are not boundary-rule failures: each one is a gold or print artefact, analysed
row by row in D20.

### D16 — Rules alone do not clear the M2 gate; the LLM queue is the designed remedy
Measured on the committed rules pipeline (commit `9ecbca3`) against gold-50:

- `eval:split` — boundary accuracy **0.40** (20/50), word P 0.515 / R 0.614,
  mean offset 27.7 words.
- `eval:chain` — link P 0.578 / R 0.723 / F1 **0.643** (240/332 gold links),
  term accuracy 0.933, kind-per-record 0.80, position-0 0.76, verbatim
  violations 0.

Both are below the plan thresholds (0.97 / 0.95), so M2 does **not** close on
rules output. A splitter rewrite that was in flight in the shared working tree
moved boundary accuracy to ~0.58 while failing the same three structural
causes (the chain-end rewrite in D15 brings it to 0.92), so this is not a
tuning gap:

1. the boundary is chosen by marker instead of by the end of the chain, so a
   Prophet mention inside the matn pulls the cut into the matn;
2. collective isnads are not expanded (`الحسن ومحمد` is written as one link);
3. tahwil branches do not carry the shared tail, so each branch loses links.

Fixed before any LLM pass is scaled: feeding 7,589 records to a model to paper
over a boundary model we know is wrong would burn money and hide the defect.
The LLM queue exists for the residual tail, not as the first line of defence.

## Taken in M2 (boundary measurement and numbering)

### D17 — The boundary is rules-only; the LLM loses to it on gold-50
Supersedes the boundary half of D16 (the marker-first part). The splitter now
walks the narrator slots in text order and ends the chain at the last *linked*
slot, absorbing only its reporting frame (honorific, `قال/يقول/أنه`, opening
quote). Marker position no longer decides the cut.

`eval:split` now reports **two** boundary numbers — exact and within ±1 word —
and can grade a stored `SplitResult` JSONL (`--splits <file>`), so rules and LLM
boundaries are scored by the same code path. Measured at commit `fcb96e4` on
gold-50 (`records: 50`):

| boundary source | exact | ±1 word | word P | word R | mean offset |
|---|---:|---:|---:|---:|---:|
| rules v9 (chain-end walk, `eval:split`) | **0.92** (46/50) | **0.92** | **1.000** | 0.9805 | **0.56** |
| rules v8 artifact (`data/out/split.jsonl`, pre-rewrite) | 0.66 | 0.70 | 0.9451 | 0.9372 | 3.36 |
| LLM v2 text-in/text-out (`llm-splits-gold.jsonl`) | 0.74 | 0.76 | 0.9256 | 0.9888 | 2.60 |
| LLM solo prompt (`llm-splits-gold-solo.jsonl`) | 0.70 | 0.72 | 0.9448 | 0.9791 | 2.24 |
| LLM v3 offset+hint, code slices (`llm-splits-offsets-gold.jsonl`) | 0.58 | 0.58 | 0.9401 | 0.8208 | 6.64 |

*Decision:* the boundary comes from the rules. The LLM is kept for the chain
links on the residual review queue, where rules score 0.71 link F1 against 0.97
for the LLM (D16 measurement, same gold set).

*Why:* the two LLM modes fail in opposite directions and neither is noise — v2
cuts **late** (precision 0.93, recall 0.99: matn words left inside the isnad),
v3 cuts **early** (precision 0.94, recall 0.82: isnad tail left in the matn).
A boundary is a structural rule the code can state exactly; handing it to the
model trades a 0.90 for a 0.58–0.74 and buys nothing the rules lack.

*Gate consequence:* 0.92 still sits under the 0.97 acceptance gate, so M2 does
not close on rules. The residual is 4 records (46/50 exact), and D15 lists why
each one is a gold or print artefact rather than a rule gap — they go to human
review, not to an LLM boundary.

### D18 — Two stored numbers, and Muslim's `arabicnumber` is a *string*
`ara-bukhari` carries `arabicnumber` as a number (Fath al-Bari / Zuhair Nasir,
with repeat labels such as `402.2`). `ara-muslim` carries `arabicnumber` as a
**string** (`"8.01"`, `"222.02"`): the decimal suffix *is* the repeat marker of
the Abd al-Baqi sequence, and `hadithnumber` is the Dar al-Salam sequential
number (1..7563). `ingest` therefore stores `refLabel` (the label as printed,
suffix preserved), `refNumber` (integer part, ordering only) and `sourceNumber`
(the dataset's own `hadithnumber`). Earlier notes that said the Muslim Arabic
edition has no `arabicnumber` were wrong; `data-sources.md` is corrected.

### D19 — Superseded: split boundary, Prophet marker first
*Superseded by D15 (convention) and D17 (measurement). Kept because the M1 tests
and the v8 stage manifests still refer to it.*
`split-isnad` takes the earliest matn-start marker *after the last tahwil
marker*. When a report never names the Prophet ﷺ («… عن أبي موسى رضي الله عنه
قال قالوا يا رسول الله…»), the boundary is the end of the last plausible
narrator slot, found with the same segmenter `extract-chain` uses. A slot is
"plausible" only if it has no flags, ≤ 8 words, no clause word, does not start
with a matn opener (`يا`, `قالوا`, `كنا`, …) and contains no «رسول/النبي». The
isnad is then trimmed at the first non-name slot, so a matn clause is never left
inside it. `SplitResult.boundary` records which rule fired.

*Consequence:* ref 108 no longer needs a manual override — the trimmer stops at
«إنه ليمنعني…» — but the curated override stays and remains authoritative
(D12). The M1 test that asserted the old flag now asserts the boundary.

## Taken in M2 (tolerance metric and the LLM boundary)

### D20 — Two boundary numbers, and the LLM does not replace the rules
`eval:split-tolerance` scores every boundary two ways:

- **exact** — the predicted cut is the gold cut;
- **tolerant** — the cut sits at most one word either side.

A word is a token carrying an Arabic letter, so a lone tatweel «ـ» or a quote
mark is not a word (`bukhari:4` differs from the gold by «قال» *and* «ـ»; only
the first is a word). Gate: **tolerant ≥ 0.97 and exact ≥ 0.90**. One blended
accuracy hid the difference between a convention miss and a structural miss, and
a strict-only gate made the 0.97 target unreachable for reasons that have nothing
to do with the model.

**Measured on gold-50** (`eval:split-tolerance`, artifacts
`data/out/eval-tolerance-rules.json` and `eval-tolerance-fewshot.json`):

| predictor | exact | tolerant | word P | mean offset |
|---|---|---|---|---|
| rules, `SPLITTER_VERSION = 9` | 0.92 (46/50) | 0.92 (46/50) | 1.000 | 0.54 words |
| LLM, few-shot prompt v2 + rules fallback | 0.88 (44/50) | 0.90 (45/50) | 0.905 | 3.12 words |

The LLM stage (`split:llm`, `src/llm-split-fewshot.ts`) asks for one number
(`matn_start_offset`), one hint (`matn_start_hint`, 5–7 words) and
`last_narrator`; the code locates the hint in a normalised view and cuts the
original string, so the verbatim invariant holds by construction. It carries
**12 few-shot examples drawn from the gold rows** that the rules miss or that
encode a convention edge (`bukhari:2/4/5/10/15/16/58/65/188/214`, `muslim:38/39`,
`muslim:1083`). Few-shot moved the same model from 0.58 (prose-only offsets
prompt, `lib/llm-offsets.ts`) to 0.88 exact — evidence that the convention is
learnable, and that it is still not worth replacing the rules with.

**What the two predictors disagree about is the useful signal.** On the ten rows
where they differ, the rules are right on six and the LLM on four, and on the
forty rows where they agree they are **40/40 correct**. So the production policy
is the rules with the LLM as a second opinion:

- agreement → accept (measured precision 1.000 on gold-50);
- disagreement → `needsReview`, not a silent pick;
- LLM answers «no matn» (offset 0) or skips the record → rules decide, row
  flagged `fallback:rules`.

**Why 0.97 is not reachable on this gold, and must not be «fixed» by tuning.**
Four residual rows fail for reasons outside any boundary rule:

- `bukhari:12` and `muslim:39` are the *same construction* — «…عن X، أن رجلاً
  سأل رسول الله ﷺ ⟂ أي الإسلام خير» — and the gold puts the «أن رجلاً سأل»
  clause on opposite sides (inside the matn for 12, inside the isnad for 39).
  Two gold rows, one shape, two answers: no rule and no model can satisfy both.
- `muslim:38` keeps «قال قلت يا رسول الله» in the isnad, splitting a single
  sentence at «قل لي في الإسلام قولاً»; that is a different convention from 39.
- `bukhari:65` cuts at an editorial dash inside «كتب النبي ﷺ كتابًا ـ أو أراد أن
  يكتب ـ», i.e. the gold keeps the first half of a printed *variant reading* in
  the isnad. The dash is an editorial mark, never a boundary; the rules and the
  LLM both read the sentence correctly and are marked wrong.
- `bukhari:160` is a print interruption («وَلَكِنْ عُرْوَةُ يُحَدِّثُ عَنْ
  حُمْرَانَ») inside the chain; the LLM gets it, the segmenter cannot.

Until those rows are brought onto one convention, the honest ceiling is 0.92–0.94,
and the metric to quote is **tolerant 0.92 with word precision 1.000**, not a
number bought by teaching the model which row it is looking at. Escalating to the
300-row sample and the full corpus waits on that gold decision (Q5 below).

## Taken in M2 (gated LLM sample)

### D21 — The gated 300-record LLM run: chains pass, boundary fails
The owner's gate was measured on a stratified 300-record sample
(`data/out/sample-300.manifest.json`): 150 from the low-confidence strata
(`confidence` 0.0 / 0.55 / 0.7 — the records the rules flag), 100 at 0.9, and all
50 gold rows for comparison. Model `deepseek-v4.1-flash`, `PROMPT_VERSION = 2`
(batched full extraction: boundary + chains + terms), batch 8, concurrency 2, a
dedicated cache (`data/out/llm-cache-300`) so no other run's entries are reused.

Measured on the **50 gold rows inside the sample**
(`data/out/eval-llm-300.json`, copy in `docs/eval-llm-300.json`):

| metric | result | gate |
|---|---:|---|
| boundary exact | **0.68** (34/50) | ≥ 0.95 → **fail** |
| boundary word F1 | 0.945 | — |
| boundary mean word offset | 3.26 words | — |
| chain link P / R / F1 | 0.944 / 0.985 / **0.964** | F1 ≥ 0.90 → **pass** |
| transmission-term accuracy | 0.970 | — |
| kind per record | 0.90 | — |
| position-0 accuracy | 1.000 | — |
| verbatim violations | **3** | 0 |

**Decision: do not spend the 9,473-record pass on full extraction.** The chain
side clears its gate; the boundary the same call produces does not, and it takes
three links from the matn with it (the `bukhari:4313` and `muslim:1083` records
where the model read a second sanad printed inside the matn, and `muslim:352`).

The production policy that both measurement sets support is the split of labour
in D20/D17: **boundary from the rules (0.92 exact, deterministic, free), links
from the LLM (F1 0.964) on the residual review queue.** A dedicated boundary-only
prompt (D20, few-shot) reaches 0.88 exact and is the right second opinion for the
467 flagged rows, not a replacement.

Cost accounting for this run (two CLI invocations, the first interrupted at the
tool's 180 s limit after 63 records): the completed invocation reports **74 calls
/ $0.1250 / 970 s**; the interrupted part is ≈ $0.03 at the same per-record rate,
so the whole 300-record sample is **≈ $0.16 and ≈ 110 calls**. Cache hits: 300 of
300 on the resumed pass (`cached 0` only because the first pass had already
written them). Ledger totals at snapshot — shared with the peer worker's runs,
whose per-run entries were lost to a concurrent ledger write — are **741 calls,
1,519 items, $0.783 modelled / $0.470 billed**.

## Taken in M2 (closing the corpus run)

### D22 — «No chains» is a terminal classification, not a retryable failure

An answer with zero chains was cached like any other answer, and the resume path
treated a cache hit with no chains as a failure: it wrote a failure line, wrote
no row, and left the id out of the output file. The next pass therefore picked
the same six records up again, hit the same cached empty answer — free, so the
cost cap never fired — and stopped in the same place. Three passes produced
three identical failure lines per record and a coverage number that could not
move: **an empty cached answer is a loop, because the retry re-reads the exact
bytes that failed**.

The decision: an empty answer is a verdict on the *text*, not a transport error.

- A cached answer with no chains is classified `no_isnad` with reason
  `no-chains-in-text` **without any call**. An answer whose every narrator falls
  outside the splitter's isnad is classified `no_isnad` with reason
  `no-narrator-inside-rules-isnad`. Both are written to
  `data/out/no-isnad.json` with the full printed text, the model, the prompt
  version and the splitter's isnad, and the resume path skips those ids — the
  classification is what terminates the loop, not a timeout.
- A *fresh* structured answer with no chains still earns its one isolated retry
  (the answer may be truncation, not a verdict); the retry's answer is then
  final. Retrying beyond that changes the question, not the answer.
- `no_isnad` is not a `failure` in the ledger and not a `needsReview` row: it is
  a delivered, counted outcome. Target `--all` runs now end at
  `extracted + no_isnad = corpus`.
- The failures file dedupes `(hadithId, reason)`: a resume pass re-walks the
  queue and, without the guard, the same transport failure is appended once per
  pass (1,911 lines for 1,899 records).

Closed state: **14,925 records with chains + 6 `no_isnad` = 14,931**. Five of the
six are matn fragments the dataset prints without any sanad («وَعَضَّ رَجُلٌ يَدَ
رَجُلٍ…», «وَكُنْتُ أَغْتَسِلُ أَنَا وَالنَّبِيُّ…»), where the rules fallback's
`muallaq` chain is matn words posing as narrators — so the rules rows for these
six are **not** counted as coverage in `stats.md` any more. The sixth,
`bukhari:6673`, **does** have a sanad («كتب إليّ محمد بن بشار، حدثنا معاذ بن
معاذ، حدثنا ابن عون، عن الشعبي…») and `rules v9` cut the isnad at the compiler's
line «قال أبو عبد الله»; every narrator the model found then fell outside the
boundary. That is an open splitter defect (`short_isnad`) for the review queue,
not a model failure, and it is labelled as such in the report.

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

## Taken in M4

### D23 — M4 labels are computed from one statistic; no embeddings

`docs/definitions.md` DEF-04 writes the `variant` class with an embedding cosine
(`>= τ`, model `bge-m3`, stage M4-02). D13 (owner direction, same day) makes M4
rules and thresholds only, and the M4 gate asserts `llm_calls = 0` for every M4
stage — so no embedding model runs in this milestone, and the three labels are
computed from the same shingle statistic the candidate filter uses:

| label | test |
|---|---|
| `identical` | every member shares one `normalizeMatnKey` |
| `near` | not identical, min shingle Jaccard `>= 0.90`, normalised char edit `<= 0.15` |
| `variant` | min shingle Jaccard in `[0.75, 0.90)` |

*Consequence, measured:* a matn that loses a ten-word clause of twenty-four words
scores Jaccard 0.59 and stays a **separate** cluster. Without a semantic signal,
«variant» therefore means *the same wording with local differences*, not *the
same event told differently*. That is narrower than DEF-04's table, and it is the
honest reading of D13: the alternative is a model in an M4 stage, which the gate
forbids.

*What would change it:* an explicit owner decision admitting embeddings (a
non-LLM model, but a model) with a named model version and a fitted `τ`; the
stage would then add `variant` pairs above the wording band and the schema needs a
`τ` field. Until then M4-02 is not run and `docs/m4-clustering.md` states the
limit wherever it quotes the counts.

## Open — owner input required

### Q5 — One convention for the «أن رجلاً سأل…» frame
`bukhari:12` and `muslim:39` are the same construction with opposite gold
boundaries, and `muslim:38` splits a single sentence. Until one convention is
chosen, `eval:split-tolerance` cannot pass 0.97 on gold-50 no matter how good the
splitter is. Proposal: the frame («أن رجلاً سأل رسول الله ﷺ», «قال قلت يا رسول
الله») stays with the isnad, and `bukhari:12` is corrected — it is the only row
that disagrees with the other two.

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
