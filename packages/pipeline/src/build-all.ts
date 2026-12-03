import { pathToFileURL } from 'node:url';

import { buildGraph } from './build-graph';
import { extractChain } from './extract-chain';
import { ingest } from './ingest';
import { narrators } from './narrators';
import { splitIsnad } from './split-isnad';

/**
 * Runs the whole M1 chain in order, so the slice is reproducible from one
 * command: `pnpm --filter @isnad/pipeline all`.
 *
 * Each stage is idempotent and overwrites its own file under `data/out/`;
 * `data/raw/` is refetched. Nothing here touches the database — there is none
 * before M3 (decisions.md D1).
 */
async function main(): Promise<void> {
  const ingested = await ingest();
  console.log(`ingest      ${ingested.records} records → slice ${ingested.sliceRecords}`);

  const split = await splitIsnad();
  console.log(`split       ${split.length} rows, ${split.filter((row) => row.needsReview).length} flagged`);

  const chains = await extractChain();
  console.log(
    `extract     ${chains.length} chains, ${chains.filter((chain) => chain.origin === 'manual').length} manual`,
  );

  const resolved = await narrators();
  console.log(
    `narrators   ${resolved.narrators.length} used, ${resolved.narrators.filter((entry) => entry.needsReview).length} flagged`,
  );

  const bundle = await buildGraph();
  console.log(`graph       ${bundle.graphs.length} clusters, ${bundle.matns.length} matn rows`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
