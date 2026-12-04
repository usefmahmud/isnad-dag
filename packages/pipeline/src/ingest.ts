import { pathToFileURL } from 'node:url';

import {
  type Book,
  type RawHadith,
  RawHadithSchema,
  type SliceCluster,
  SliceFileSchema,
} from '@isnad/shared';

import { readJson, writeJson } from './lib/io';
import { paths } from './lib/paths';
import { runStage } from './lib/stage';

/**
 * Phase 1, stage 1 — ingest.
 *
 * Downloads the pinned `fawazahmed0/hadith-api@1` editions (Unlicense, see
 * docs/data-sources.md) and writes one raw file per book. Each record keeps
 * *both* numbers: `refLabel` (the print's reference label, suffix preserved) and
 * `sourceNumber` (the dataset's own `hadithnumber`). Storing one number only is
 * the mistake decisions.md D2 exists to prevent.
 *
 * M1 ingested Bukhari only, for the 20-hadith slice. M2 ingests both books and
 * writes `data/out/corpus.jsonl`, the input of every later stage. Records with
 * no text at all (book introductions and nine empty Bukhari numbers) are not
 * dropped silently: they are written to `corpus.skipped.json` with a reason.
 */

export const SOURCE_VERSION = '@1';

export type Numbering = 'fath-al-bari' | 'dar-al-salam' | 'abd-al-baqi' | 'unknown';

export interface BookSource {
  book: Book;
  url: string;
  /** Which reference sequence `refLabel`/`refNumber` carry for this book. */
  numbering: Numbering;
  /** Human-readable note stored in the raw file and the report. */
  numberingNote: string;
}

export const SOURCES: Record<Book, BookSource> = {
  bukhari: {
    book: 'bukhari',
    url: `https://cdn.jsdelivr.net/gh/fawazahmed0/hadith-api${SOURCE_VERSION}/editions/ara-bukhari.json`,
    numbering: 'fath-al-bari',
    numberingNote:
      'arabicnumber = Fath al-Bari / Zuhair Nasir sequence (1..7563, with repeat suffixes such as 402.2)',
  },
  muslim: {
    book: 'muslim',
    url: `https://cdn.jsdelivr.net/gh/fawazahmed0/hadith-api${SOURCE_VERSION}/editions/ara-muslim.json`,
    numbering: 'abd-al-baqi',
    numberingNote:
      "arabicnumber is the Abd al-Baqi reference, a string with repeat suffixes ('8.01'); " +
      'hadithnumber is the Dar al-Salam sequential number (1..7563)',
  },
};

/** Kept for M1 callers: the Bukhari edition URL used by the slice. */
export const SOURCE_URL = SOURCES.bukhari.url;
export const SOURCE_LICENSE = 'Unlicense (public domain) — see docs/data-sources.md';

/** Shape of the upstream edition, narrowed to what this stage uses. */
interface EditionFile {
  metadata?: { name?: string; sections?: Record<string, string> };
  hadiths: Array<{
    hadithnumber: number;
    arabicnumber?: number | string;
    text?: string;
    reference?: { book?: number; hadith?: number };
  }>;
}

export interface SkippedRecord {
  id: string;
  book: Book;
  sourceNumber: number;
  reason: 'empty_text' | 'invalid_reference' | 'duplicate_id';
  textLength: number;
}

export interface MapResult {
  records: RawHadith[];
  skipped: SkippedRecord[];
}

/** Below this length a record is a header/footnote, not a hadith text. */
export const MIN_TEXT_LENGTH = 20;

export function mapEdition(edition: EditionFile, source: BookSource): MapResult {
  const sections = edition.metadata?.sections ?? {};
  const records: RawHadith[] = [];
  const skipped: SkippedRecord[] = [];
  const seen = new Set<string>();

  for (const hadith of edition.hadiths) {
    const text = (hadith.text ?? '').replace(/\s+/g, ' ').trim();
    // `arabicnumber` is a *string* for Muslim ('8.01'): the decimal suffix is
    // the repeat marker of the Abd al-Baqi sequence and must survive in the
    // label. `refNumber` keeps the integer part for ordering only.
    const rawReference = hadith.arabicnumber ?? hadith.hadithnumber;
    const refLabel = String(rawReference).trim();
    const numericReference = Number.parseFloat(refLabel);
    const refNumber = Math.trunc(numericReference);
    const id = `${source.book}:${refLabel}`;

    if (!Number.isFinite(numericReference) || refNumber <= 0) {
      skipped.push({
        id,
        book: source.book,
        sourceNumber: hadith.hadithnumber,
        reason: 'invalid_reference',
        textLength: text.length,
      });
      continue;
    }
    if (seen.has(refLabel)) {
      skipped.push({
        id,
        book: source.book,
        sourceNumber: hadith.hadithnumber,
        reason: 'duplicate_id',
        textLength: text.length,
      });
      continue;
    }
    if (text.length < MIN_TEXT_LENGTH) {
      skipped.push({
        id,
        book: source.book,
        sourceNumber: hadith.hadithnumber,
        reason: 'empty_text',
        textLength: text.length,
      });
      continue;
    }

    seen.add(refLabel);
    const chapter = sections[String(hadith.reference?.book ?? '')] ?? null;
    records.push({
      id,
      book: source.book,
      refNumber,
      refLabel,
      sourceNumber: hadith.hadithnumber,
      arabicText: text,
      chapter: chapter && chapter.length > 0 ? chapter : null,
    });
  }

  return { records, skipped };
}

/** Fetches one edition. Tests inject `edition` instead. */
export async function fetchEdition(source: BookSource, edition?: EditionFile): Promise<EditionFile> {
  if (edition) return edition;
  const response = await fetch(source.url);
  if (!response.ok) {
    throw new Error(`ingest: ${source.url} answered ${response.status}`);
  }
  return (await response.json()) as EditionFile;
}

export interface IngestBookOptions {
  edition?: EditionFile;
  rawPath?: string;
}

export interface IngestBookSummary {
  book: Book;
  records: number;
  skipped: SkippedRecord[];
  numbering: Numbering;
  url: string;
}

export async function ingestBook(
  book: Book,
  options: IngestBookOptions = {},
): Promise<IngestBookSummary> {
  const source = SOURCES[book];
  const edition = await fetchEdition(source, options.edition);
  const { records, skipped } = mapEdition(edition, source);

  if (skipped.length > edition.hadiths.length / 2) {
    throw new Error(
      `ingest: ${book} skipped ${skipped.length}/${edition.hadiths.length} records — refusing to write a corpus that is mostly empty`,
    );
  }

  await writeJson(options.rawPath ?? rawPathFor(book), {
    book,
    source: {
      url: source.url,
      version: SOURCE_VERSION,
      license: SOURCE_LICENSE,
      numbering: source.numbering,
      numberingNote: source.numberingNote,
    },
    fetchedAt: new Date().toISOString(),
    count: records.length,
    skipped: skipped.length,
    records,
    skippedRecords: skipped,
  });

  return { book, records: records.length, skipped, numbering: source.numbering, url: source.url };
}

function rawPathFor(book: Book): string {
  return book === 'bukhari' ? paths.rawBukhari : paths.rawMuslim;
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

/**
 * M1 slice ingest: Bukhari, plus the `slice-20.json` join of the curated
 * clusters and the fetched texts. Kept unchanged so the M1 page keeps working.
 */
export async function ingest(options: IngestOptions = {}): Promise<IngestSummary> {
  const url = options.url ?? SOURCE_URL;
  const curated = SliceFileSchema.parse(await readJson(options.curatedSlicePath ?? paths.slice));

  const edition = await fetchEdition(
    { ...SOURCES.bukhari, url },
    options.edition,
  );
  const { records } = mapEdition(edition, { ...SOURCES.bukhari, url });
  assertSliceCoverage(records, curated.clusters);

  const rawFile = {
    book: 'bukhari',
    source: {
      url,
      version: SOURCE_VERSION,
      license: SOURCE_LICENSE,
      numbering: SOURCES.bukhari.numbering,
    },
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

export interface CorpusIngestSummary {
  books: Record<Book, { records: number; skipped: number }>;
  corpusRows: number;
  skipped: SkippedRecord[];
}

/**
 * M2 corpus ingest: both books → `data/raw/<book>.json` + `data/out/corpus.jsonl`.
 * Runs inside the stage harness, so the corpus carries a manifest with the
 * sha256 of nothing (it is fetched) and a row count per book.
 */
export async function ingestCorpus(options: { editions?: Partial<Record<Book, EditionFile>> } = {}): Promise<CorpusIngestSummary> {
  const summaries = {} as Record<Book, IngestBookSummary>;
  for (const book of ['bukhari', 'muslim'] as const) {
    summaries[book] = await ingestBook(book, { edition: options.editions?.[book] });
  }

  const rows = await readRawRecords<RawHadith>(
    [paths.rawBukhari, paths.rawMuslim],
  );

  const result = await runStage<RawHadith>({
    stage: 'ingest-corpus',
    inputs: [paths.rawBukhari, paths.rawMuslim],
    output: paths.corpus,
    params: { sourceVersion: SOURCE_VERSION },
    schema: RawHadithSchema,
    produce: async () => rows,
    counts: (corpus) => ({
      rows: corpus.length,
      bukhari: corpus.filter((row) => row.book === 'bukhari').length,
      muslim: corpus.filter((row) => row.book === 'muslim').length,
    }),
  });

  const skipped = [...summaries.bukhari.skipped, ...summaries.muslim.skipped];
  await writeJson(`${paths.corpus}.skipped.json`, {
    generatedAt: new Date().toISOString(),
    count: skipped.length,
    byReason: countBy(skipped, (row) => row.reason),
    rows: skipped,
  });

  return {
    books: {
      bukhari: { records: summaries.bukhari.records, skipped: summaries.bukhari.skipped.length },
      muslim: { records: summaries.muslim.records, skipped: summaries.muslim.skipped.length },
    },
    corpusRows: result.rows.length,
    skipped,
  };
}

async function readRawRecords<T>(rawPaths: readonly string[]): Promise<T[]> {
  const files = await Promise.all(
    rawPaths.map(async (path) => (await readJson<{ records: T[] }>(path)).records),
  );
  return files.flat();
}

function countBy<T>(rows: readonly T[], key: (row: T) => string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const row of rows) {
    const bucket = key(row);
    counts[bucket] = (counts[bucket] ?? 0) + 1;
  }
  return counts;
}

async function main(): Promise<void> {
  if (process.argv.includes('--corpus')) {
    const summary = await ingestCorpus();
    console.log(
      `ingest: corpus ${summary.corpusRows} rows ` +
        `(bukhari ${summary.books.bukhari.records}, muslim ${summary.books.muslim.records}); ` +
        `${summary.skipped.length} skipped`,
    );
    return;
  }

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
