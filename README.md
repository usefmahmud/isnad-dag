# isnad-dag

Interactive **DAG of hadith transmission chains (isnads)** for Sahih al-Bukhari
and Sahih Muslim: pick a matn, see every path from the Prophet ﷺ down to the
compiler's shaykh, with branches merging at shared narrators (the *madar*).

It is a graph, not a tree — the same narrator is one node no matter how many
paths pass through him.

> The tool shows transmission paths only. It does not grade hadiths as authentic
> or weak. Any uncertain link is flagged in the UI and never resolved silently.

See [PLAN.md](PLAN.md) for the full phased plan, `docs/definitions.md` and
`docs/decisions.md` for the vocabulary and the log,
[docs/test-plan-m3-m4.md](docs/test-plan-m3-m4.md) for the measurement contract
that M3 and M4 are gated on, and
[docs/m1-slice.md](docs/m1-slice.md) for the 20-hadith slice this repo currently
renders.

## Status

| phase | state |
|-------|-------|
| M0 — scaffold, shared contracts | done |
| M1 — vertical slice: 20 Bukhari hadiths end to end | **delivered, awaiting owner review** |
| M2 — book-wide isnad parsing | not started (blocked on that review) |

## Layout

```
apps/web            Next.js 15 (App Router, RTL, Tailwind) — matn list + DAG page
apps/api            Hono API — /health, /matns, /matns/:id, /matns/:id/graph
packages/shared     Zod schemas + inferred types (GraphResponse, ChainRecord, …)
packages/pipeline   ingest, split-isnad, extract-chain, narrators, build-graph
data/curated/       reviewed inputs: slice-20, narrators, chain overrides
data/raw, data/out  fetched + generated artefacts (git-ignored, reproducible)
docs/               definitions, decision log, M1 review notes
```

Pipeline stages read and write JSONL/JSON under `data/`, so every stage can be
re-run on its own. Workspace packages ship TypeScript sources (`exports` →
`src/index.ts`); Next compiles them through `transpilePackages`, node apps run
them with `tsx`.

## Local development

Requires Node >= 20.9 and pnpm 12 (`corepack enable pnpm`).

```bash
pnpm install

# pipeline: ingest → split → extract → narrators → graph (writes data/out/*)
pnpm --filter @isnad/pipeline all

# or one stage at a time
pnpm --filter @isnad/pipeline ingest
pnpm --filter @isnad/pipeline split-isnad
pnpm --filter @isnad/pipeline extract-chain
pnpm --filter @isnad/pipeline narrators
pnpm --filter @isnad/pipeline build-graph

pnpm dev:web       # http://localhost:3000        (reads data/out directly)
pnpm dev:api       # http://localhost:3001/matns  (reads data/out directly)

pnpm -r typecheck
pnpm -r test
pnpm lint
pnpm --filter @isnad/web build
```

No database and no containers: M1 reads and writes JSON under `data/`
(decisions.md D1). `data/raw/bukhari.json` is ≈ 10 MB and is refetched by
`ingest`; point `ISNAD_DATA_DIR` at another tree to work on a different snapshot.

## The graph page

`/matn/[id]` renders React Flow with an ELK layered layout, direction `DOWN`:
the Prophet ﷺ at the top, the compiler at the bottom, colours by tabaqa, a
distinct shape for the Companion and for the madar, edge thickness by the number
of hadiths it carries, dashed edges for mu'allaq and mursal, and ⚠ on anything
flagged `needsReview`. RTL throughout, Amiri / Noto Naskh Arabic, light and dark.

## Data

Texts come from [`fawazahmed0/hadith-api`](https://github.com/fawazahmed0/hadith-api)
pinned to the `@1` release (Unlicense). Each record keeps two numbers:
`refNumber` (the reference sequence: Bukhari 1..7563) and `sourceNumber` (the
dataset's own field). The provenance caveat is recorded in
`docs/data-sources.md` — read it before redistributing any text.

## CI

`.github/workflows/ci.yml` runs on Node 20: `pnpm install --frozen-lockfile`,
`pnpm -r typecheck`, `pnpm -r test`, `pnpm lint`, then a production build of
`apps/web` (which does not need `data/`: every loader degrades to an empty state).
