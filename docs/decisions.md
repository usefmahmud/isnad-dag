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
