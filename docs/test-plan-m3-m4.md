# Test plan — M3 (narrator resolution) and M4 (matn clustering)

Owner direction of 2026-12-04: M3 and M4 run **in parallel** with the UI review of
M8-prep work. This file is the measurement contract for both milestones. It is
normative in the same sense as `definitions.md`: a ticket is not done because the
code runs, it is done when the row below has a measured value and a comparison
source attached.

Sources of truth: `PLAN.md` §5, `docs/definitions.md` (`DEF-01` … `DEF-08`),
`docs/decisions.md` (D3, D7, D13, D14).

## 0. Rules that apply to every row

1. **No percentage without its denominator.** Every number in a sign-off is
   printed as `numerator / denominator` (e.g. `1,842 / 2,101 = 87.7%`).
2. **The comparison source is named, not implied.** A metric compared against
   "the data" is not a metric. Every row names the artifact or edition it is
   compared to.
3. **The evaluating script is the only reader of the gold set.** Runtime stages
   never read `data/gold/` (asserted in CI).
4. **Determinism is a test, not a hope.** Every stage is rerun on the same input
   and must produce a byte-identical output or an identical partition; the diff is
   attached.
5. **A failure is reported, not tuned away.** Thresholds below are gates. Raising
   a threshold to make a run pass is a decision entry (D-number), not a commit.
6. **Nobody grades a hadith.** No metric here measures authenticity, and no
   output field may express it (D7, D13). See the CI grep test in §4.
7. **Sign-off requires a named human reviewer.** The metrics can be *produced* by
   the team; the gold sets and the audits only become gates when a qualified
   reviewer is named (open question **Q3 / D-05**). Until then every audit is
   labelled `unverified` and the milestone stays open.

## 1. Gold sets and audit artifacts

| id | artifact | size | built by | compared against |
|---|---|---|---|---|
| G-RIJAL | `data/gold/reviews/rijal-v1.md` | 20 entries | M3-01 | printed Taqrib al-Tahdhib entry + OpenITI line locator |
| G-REL | `data/gold/reviews/relations-v1.md` | 20 relations | M3-02 | tarjama text, matched phrase quoted |
| G-NAMES | `data/gold/names-v1.json` | 50 `raw_name` values sampled from M2 output | M3-03 | rijal entry ids, table of hits |
| G-LINKS | `data/gold/links-200-v1.json` | **200 links**, stratified by book, tabaqa and chain position, seeded | M3-06 | hand-assigned `narrator_id` + `wrong_merge` flag per link |
| G-MATN | `data/gold/matn-pairs-v1.json` | 100 hadith records + pairwise labels | M4-01 | printed text (Fath al-Bari / Abd al-Baqi numbering) + reviewer class per DEF-04 |
| G-CLUST | `data/gold/cluster-audit-v1.json` | **100 hadiths** (same sample, cluster partition) | M4-07 | hand-built cluster partition over the same 100 records |

`G-LINKS` and `G-CLUST` are the two samples the owner named (200 links, 100
hadiths). Both are seeded and reproducible: the selection script records the seed
and a rerun must select the identical sample (asserted by diff).

## 2. M3 — stage by stage

| # | stage (ticket) | manual sample | metric & gate | comparison source | artifact |
|---|---|---|---|---|---|
| M3.1 | Rijal ingestion (`M3-01`) | 20 entries | entry-count delta vs source `= 0`; `death_year_h` present `>= 95%`; 0 records without `bio_ref` | Taqrib entry count (recount script) + OpenITI locator | `rijal-v1.md`, run manifest |
| M3.2 | Shaykh–tilmidh relations (`M3-02`) | 20 relations | `>= 20,000` directed edges; 0 self-edges; 0 duplicate pairs | tarjama pattern hit, phrase quoted | `relations-v1.md` |
| M3.3 | Alias index (`M3-03`) | 50 raw names | hit@5 `= 100%` on the 50; `>= 1` alias per narrator; lookup p95 `< 5 ms` | rijal ids (G-NAMES) | table in ticket |
| M3.4 | Candidate generation (`M3-04`) | 50 raw names | recall@10 `>= 0.98`; 0 capped links on gold | G-LINKS (subset) | `eval:candidates` output |
| M3.5 | Constraint filter (`M3-05`) | 50 links | each filter's effect measured separately: links removed, correct removals, wrong removals = 0 on gold | G-LINKS | filter ablation table |
| M3.6 | Linker + eval (`M3-06`) | **200 links** | **coverage `>= 85%`** (DEF-08); **wrong merges `= 0`** on the 200; accuracy at `confidence >= 0.90` `>= 0.95`; `confidence < 0.90 AND needs_review = false` `= 0`; every flagged link has an enum reason | G-LINKS | `eval:resolve` report |
| M3.6b | Chain-level coverage (`M3-06`) | — | **chain coverage `>= 85%`** of the **21,387** chains in `data/out/chains-llm.jsonl` (DEF-08, Chain coverage): a chain counts only when every link in it is auto-accepted | chain inventory + `eval:resolve` report | chain-coverage table in `m3-linker.md` |
| M3.7 | Registry size (`M3-01`/`M3-06`) | — | **`rijal.json` `<= 30 MB`** on disk (`du -b`, asserted in CI) | the shipped artifact | CI log |
| M3.8 | Review queue (`M3-09`) | 30 flagged links | every reviewed link produces an append-only decision row; 0 pipeline-cleared flags | decision log | `review-queue-*.jsonl` |

**M3 gate (all of the following, measured on the full corpus of both books):**

- coverage `>= 85%` of narrator slots resolved to a single identity (DEF-08),
- chain coverage `>= 85%` of the **21,387** chains, a chain counting only when
  every one of its links is auto-accepted (DEF-08, *Chain coverage*),
- `0` wrong merges in the 200-link audit,
- `rijal.json <= 30 MB`,
- every link below `0.90` confidence is `needs_review` **with a reason**,
- accuracy `>= 0.95` inside the auto-accept band,
- rerun determinism on the same input.

A milestone that reports `87%` coverage with a single wrong merge **fails**: the
merge is the harder failure, because it corrupts every cluster that touches it.

## 3. M4 — stage by stage

| # | stage (ticket) | manual sample | metric & gate | comparison source | artifact |
|---|---|---|---|---|---|
| M4.1 | Normalization + fingerprint (`M4-01`) | 100 hadiths, 50 labelled pairs | class agreement `>= 95%`; identical-class precision `= 100%` (a false identical merges two texts) | G-MATN (DEF-04 classes) | `matn-pairs` report |
| M4.2 | Embeddings (`M4-02`) | 20 vectors | dim `= 1024` for 100% of vectors; 0 cache misses on rerun; model + version in manifest | model card of `bge-m3` | run manifest |
| M4.3 | Clustering (`M4-03`) | 100 hadiths | **exact partition match `= 100%`** on the sample: same number of clusters and identical membership sets; `ARI = 1.00` on rerun | G-CLUST | `eval:cluster` output |
| M4.4 | Boundary queue (`M4-04`) | 20 boundary pairs | every pair in the band is queued; split/merge decision persisted with reviewer | decision log | `cluster-review-*.jsonl` |
| M4.5 | Representative + title (`M4-05`) | 20 clusters | medoid is a member of its own cluster (100%); title Arabic, no grading vocabulary | G-CLUST | ticket table |
| M4.6 | Shahid builder (`M4-06`) | 20 relation pairs | 0 intra-Companion shahid edges; every edge has both cluster ids present | G-CLUST | `cluster_relations.jsonl` |
| M4.7 | Cluster counts (`M4-03`) | 100 clusters | **`path_count`, `book_count`, `number_count` present for 100% of clusters** (DEF-07); `number_count == member_count` asserted; graph recomputation agrees | member ids, recount script | counts report |
| M4.8 | eval:cluster (`M4-07`) | 100 hadiths | precision, recall, F1 printed with composition; exit 1 below `0.90` | G-CLUST | CI log |
| M4.9 | No-LLM guarantee (D13) | — | `llm_calls = 0` in every M4 stage manifest; 0 LLM imports in M4 modules | static check + manifest | CI assertion |

**M4 gate (all of the following):**

- exact match on the 100-hadith sample: **100%**, same partition, not merely
  "precision and recall >= 0.90",
- three counts computed for **every** cluster, with their member ids,
- **no authenticity judgment** anywhere in the output schema, prompts or UI,
- `llm_calls = 0` for every M4 stage.

An `0.90` P/R result is now a *regression floor*, not the gate: the owner asked
for an exact match on the sample, so the sample must be reproducible and the
partition identical.

## 4. CI assertions (the parts that must never be checked by eye)

```
# M3
assert count(confidence < 0.90 and needs_review == false) == 0
assert count(needs_review and reason not in REASON_ENUM) == 0
assert du -b data/out/rijal.json <= 30 * 1024 * 1024
assert coverage_report.denominator == total_links                      # not a subset
assert chain_coverage_report.denominator == 21387                     # every chain
assert count(chain with any link lacking narrator_id or needs_review) == 0
                                                                      # in the numerator only
# M4
assert all(llm_calls == 0 for stage in m4_manifest)
assert all(c.number_count == len(c.member_ids) for c in clusters)
assert not re.search(r"sahih|da'if|daif|hasan|grade|hukm|صحيح|ضعيف|حكم",
                     json.dumps(m4_outputs) + schema_source + prompts_source)
assert rerun_partition_ari == 1.00
```

## 5. Out of scope for this plan

Authenticity or reliability judgment (D7); performance of the web UI (M7 budget,
#61); the Postgres migration itself (#25) beyond the JSONL/DB row-count parity
assertion; anything about the licensing of source texts (#3, D6).

## 6. Known blockers

| blocker | affects | what it needs |
|---|---|---|
| No named gold-set / audit reviewer (**Q3 / D-05**) | M3.6, M4.3, M4.8 sign-off | owner names the person and the sign-off path |
| D-03 (Postgres at M3) undecided | #25, M6/M7 data layer | owner yes/no + port + volume |
| D-08 (shahid threshold, transitivity) undecided | M4.6 | owner decision |
| Source text provenance caveat (D6) | publication, not measurement | #3 license audit |
