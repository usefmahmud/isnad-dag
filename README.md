# isnad-dag

Interactive **DAG of hadith transmission chains (isnads)** for Sahih al-Bukhari
and Sahih Muslim: pick a matn, see every path from the Prophet ﷺ down to the
compiler's shaykh, with branches merging at shared narrators (the *madar*).

It is a graph, not a tree — the same narrator is one node no matter how many
paths pass through him.

> The tool shows transmission paths only. It does not grade hadiths as authentic
> or weak. Any uncertain link is flagged in the UI.

See [PLAN.md](PLAN.md) for the full phased plan and `docs/` for definitions and
decisions.

## Layout

```
apps/web          Next.js 15 (App Router, TypeScript, Tailwind) — placeholder page
apps/api          Hono API — GET /health, stub GET /matns
packages/shared   Zod schemas + inferred types (ChainExtraction, GraphResponse,
                  HadithRecord, ChainLink, …)
packages/pipeline TypeScript stages: split-isnad, extract-chain, build-graph
data/             raw sources, gold set, pipeline output (all JSONL)
docs/             definitions and decision log
```

Pipeline stages read JSONL and write JSONL, so every stage can be re-run on its
own. Workspace packages ship TypeScript sources (`exports` → `src/index.ts`);
Next compiles them through `transpilePackages`, node apps run them with `tsx`.

## Local development

Requires Node >= 20.9 and pnpm 12 (`corepack enable pnpm`).

```bash
pnpm install

pnpm dev:web       # http://localhost:3000
pnpm dev:api       # http://localhost:3001/health

pnpm -r typecheck
pnpm -r test
pnpm lint
pnpm --filter @isnad/web build
```

Pipeline stubs (they throw `NotImplementedError` until phase 1 lands):

```bash
pnpm --filter @isnad/pipeline split-isnad   data/raw/bukhari-20.jsonl data/out/split.jsonl
pnpm --filter @isnad/pipeline extract-chain data/out/split.jsonl     data/out/chains.jsonl
pnpm --filter @isnad/pipeline build-graph   data/out/chains.jsonl    data/out/graphs.jsonl
```

No database and no containers are needed yet: M0 is the scaffold plus the shared
contracts only.

## CI

`.github/workflows/ci.yml` runs on Node 20: `pnpm install --frozen-lockfile`,
`pnpm -r typecheck`, `pnpm -r test`, `pnpm lint`, then a production build of
`apps/web`.
