import { pathToFileURL } from 'node:url';

import { type RawHadith, SliceFileSchema, type SliceCluster } from '@isnad/shared';

import { readJson, writeJson } from './lib/io';
import { paths } from './lib/paths';

/**
 * Phase 1, stage 1 — ingest.
 *
 * Downloads the pinned `fawazahmed0/hadith-api@1` Bukhari edition (Unlicense,
 * see docs/data-sources.md) and writes `data/raw/bukhari.json` with *both*
 * numbers per record: `refNumber` (arabicnumber, the Fath al-Bari / Zuhair
 * Nasir sequence this project treats as the reference) and `sourceNumber`
 * (hadithnumber, the dataset's own field). Storing one number only is the
 * mistake decisions.md D2 exists to prevent.
 *
 * The slice file (`data/out/slice-20.json`) is written here too, because it is
 * the join of the hand-curated cluster list and the fetched texts.
 */

export const SOURCE_VERSION = '@1';
export const SOURCE_URL = `https://cdn.jsdelivr.net/gh/fawazahmed0/hadith-api${SOURCE_VERSION}/editions/ara-bukhari.json`;
export const SOURCE_LICENSE = 'Unlicense (public domain) — see docs/data-sources.md';

/** Shape of the upstream edition, narrowed to what this stage uses. */
interface EditionFile {
  metadata: { name?: string; sections?: Record<string, string> };
  hadiths: Array<{
    hadithnumber: number;
    arabicnumber: number;
    text: string;
    reference?: { book?: number; hadith?: number };
  }>;
}

export interface IngestOptions {
  /** Overrides the pinned URL; only tests and mirrors should need this. */
  url?: string;
  /** Injected for tests: returns the parsed edition instead of fetching. */
  edition?: EditionFile;
  rawPath?: string;
  slicePath?: string;
  curatedSlicePath?: string;
}

export interface IngestSummary {
  records: number;
  sliceRecords: number;
  clusters: number;
  refNumbers: number[];
}

export function mapEdition(edition: EditionFile): RawHadith[] {
  const sections = edition.metadata.sections ?? {};

  return edition.hadiths.map((hadith) => {
    const refLabel = String(hadith.arabicnumber);
    const refNumber = Math.trunc(hadith.arabicnumber);
    if (!Number.isFinite(hadith.arabicnumber) || refNumber <= 0) {
      throw new Error(`arabicnumber is not a positive number for source hadith ${hadith.hadithnumber}`);
    }

    const chapter = sections[String(hadith.reference?.book ?? '')] ?? null;

    return {
      id: `bukhari:${refLabel}`,
      book: 'bukhari' as const,
      refNumber,
      refLabel,
      sourceNumber: hadith.hadithnumber,
      arabicText: hadith.text.replace(/\s+/g, ' ').trim(),
      chapter: chapter && chapter.length > 0 ? chapter : null,
    };
  });
}

/** Rejects duplicate or missing reference labels before anything is written. */
export function assertSliceCoverage(
  records: readonly RawHadith[],
  clusters: readonly SliceCluster[],
): void {
  const byLabel = new Map<string, RawHadith>();
  for (const record of records) {
    if (byLabel.has(record.refLabel)) {
      throw new Error(`duplicate refLabel ${record.refLabel} in the ingested edition`);
    }
    byLabel.set(record.refLabel, record);
  }

  const seen = new Set<number>();
  for (const cluster of clusters) {
    for (const ref of cluster.refNumbers) {
      if (seen.has(ref)) {
        throw new Error(`ref ${ref} is listed in more than one cluster`);
      }
      seen.add(ref);
      const record = byLabel.get(String(ref));
      if (!record) {
        throw new Error(`ref ${ref} (cluster ${cluster.clusterId}) is missing from the source`);
      }
      if (record.arabicText.length < 40) {
        throw new Error(`ref ${ref} has a suspiciously short text (${record.arabicText.length})`);
      }
    }
  }
}

export async function ingest(options: IngestOptions = {}): Promise<IngestSummary> {
  const url = options.url ?? SOURCE_URL;
  const curated = SliceFileSchema.parse(await readJson(options.curatedSlicePath ?? paths.slice));

  let edition = options.edition;
  if (!edition) {
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`ingest: ${url} answered ${response.status}`);
    }
    edition = (await response.json()) as EditionFile;
  }

  const records = mapEdition(edition);
  assertSliceCoverage(records, curated.clusters);

  const rawFile = {
    book: 'bukhari',
    source: { url, version: SOURCE_VERSION, license: SOURCE_LICENSE },
    fetchedAt: new Date().toISOString(),
    count: records.length,
    records,
  };

  await writeJson(options.rawPath ?? paths.rawBukhari, rawFile);

  const byRef = new Map(records.map((record) => [record.refNumber, record]));
  const sliceRecords = curated.clusters.flatMap((cluster) =>
    cluster.refNumbers.map((ref) => {
      const record = byRef.get(ref) as RawHadith;
      return {
        hadithId: record.id,
        book: record.book,
        refNumber: record.refNumber,
        sourceNumber: record.sourceNumber,
        clusterId: cluster.clusterId,
        clusterTitle: cluster.title,
        companion: cluster.companion,
        chapter: record.chapter,
      };
    }),
  );

  const sliceFile = {
    book: 'bukhari',
    source: { url, version: SOURCE_VERSION },
    generatedAt: new Date().toISOString(),
    clusters: curated.clusters.length,
    count: sliceRecords.length,
    records: sliceRecords,
  };

  await writeJson(options.slicePath ?? paths.sliceOut, sliceFile);

  return {
    records: records.length,
    sliceRecords: sliceRecords.length,
    clusters: curated.clusters.length,
    refNumbers: sliceRecords.map((record) => record.refNumber),
  };
}

async function main(): Promise<void> {
  // The upstream file is ~9.8 MB; a stale cache is not worth the complexity, the
  // CDN pins the version in the path.
  const summary = await ingest();
  console.log(
    `ingest: ${summary.records} records, slice ${summary.sliceRecords} hadiths in ${summary.clusters} clusters`,
  );
  console.log(`refs: ${summary.refNumbers.join(', ')}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
