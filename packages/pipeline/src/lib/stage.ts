import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

import type { z } from 'zod';

import { readJson, readJsonl, writeJson, writeJsonl } from './io';
import { paths } from './paths';

/**
 * The stage harness every M2 pipeline stage runs inside.
 *
 * A stage is `inputs → rows → one output file`, and this module guarantees the
 * three properties the project depends on:
 *
 * 1. **Atomic** — the output is written to a temp file and renamed. A crash
 *    mid-write leaves the previous file intact, never a half JSONL.
 * 2. **Idempotent** — a manifest records the sha256 of every input and the
 *    stage params. Re-running with the same inputs and params reuses the
 *    existing output instead of recomputing (and cannot silently change it).
 * 3. **Contract-checked** — every row is parsed by the stage's Zod schema
 *    before anything is written, so a bad row fails the stage with its line
 *    number instead of poisoning the next stage.
 *
 * The manifest is the review artefact: it says what the stage read, what it
 * wrote, how many rows it produced, and its counts by category.
 */

/** Bump when the shape of the manifest itself changes. */
export const MANIFEST_VERSION = 1;

export interface StageFileRef {
  path: string;
  sha256: string;
  bytes: number;
  rows: number;
}

export interface RunManifest {
  manifestVersion: number;
  stage: string;
  status: 'ok' | 'failed' | 'skipped';
  /** Wall-clock, ISO-8601. */
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  params: Record<string, unknown>;
  inputs: StageFileRef[];
  output: StageFileRef | null;
  counts: Record<string, number>;
  /** Reason for `failed` / `skipped`; absent on success. */
  reason?: string;
}

export interface RunStageOptions<T> {
  /** Stable stage id; also the manifest file name. */
  stage: string;
  /** Files the stage reads. Missing files are recorded with sha256 `""`. */
  inputs?: readonly string[];
  /** The single JSONL file the stage writes. */
  output: string;
  /** Anything that changes the result without changing an input file. */
  params?: Record<string, unknown>;
  /** Per-row contract. Rows are validated before the write. */
  schema: z.ZodType<T>;
  /** Computes the rows. Not called when a valid manifest allows reuse. */
  produce: () => Promise<readonly T[]>;
  /** Free-form counts recorded in the manifest (rows by kind, flagged, …). */
  counts?: (rows: readonly T[]) => Record<string, number>;
  /** Recompute even when the manifest says the output is current. */
  force?: boolean;
  /** Override the manifest directory (tests). */
  manifestDir?: string;
}

export interface RunStageResult<T> {
  rows: T[];
  manifest: RunManifest;
  /** True when the output was reused rather than recomputed. */
  reused: boolean;
}

export async function sha256File(path: string): Promise<string> {
  const data = await readFile(path);
  return createHash('sha256').update(data).digest('hex');
}

async function describeFile(path: string, rows: number): Promise<StageFileRef> {
  const info = await stat(path);
  return { path, sha256: await sha256File(path), bytes: info.size, rows };
}

/** Reads a JSONL file and validates every row against the stage contract. */
export async function readJsonlValidated<T>(
  path: string,
  schema: z.ZodType<T>,
): Promise<T[]> {
  const rows = await readJsonl<unknown>(path);
  return rows.map((row, index) => {
    const parsed = schema.safeParse(row);
    if (!parsed.success) {
      const issues = parsed.error.issues
        .map((issue) => `${issue.path.join('.') || '<row>'}: ${issue.message}`)
        .join('; ');
      throw new Error(`${path}:${index + 1} violates the row contract — ${issues}`);
    }
    return parsed.data;
  });
}

async function atomicWriteJsonl(path: string, rows: readonly unknown[]): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temp = `${path}.tmp-${process.pid}-${Date.now()}`;
  try {
    await writeJsonl(temp, rows);
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

function sameParams(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Runs one stage and returns its rows. Never throws on `reuse`; throws when a
 * row breaks the contract or the producer fails (after writing a `failed`
 * manifest, so the failure itself is evidence).
 */
export async function runStage<T>(options: RunStageOptions<T>): Promise<RunStageResult<T>> {
  const manifestDir = options.manifestDir ?? paths.manifests;
  const manifestPath = resolve(manifestDir, `${options.stage}.json`);
  const startedAt = new Date();
  const params = options.params ?? {};

  if (!options.force) {
    const reusable = await tryReuse(options, manifestPath, params);
    if (reusable) return reusable;
  }

  let rows: T[];
  try {
    rows = [...(await options.produce())];
    for (const [index, row] of rows.entries()) {
      const parsed = options.schema.safeParse(row);
      if (!parsed.success) {
        const issues = parsed.error.issues
          .map((issue) => `${issue.path.join('.') || '<row>'}: ${issue.message}`)
          .join('; ');
        throw new Error(`${options.stage}: row ${index + 1} violates the contract — ${issues}`);
      }
    }
  } catch (error) {
    const finishedAt = new Date();
    const manifest: RunManifest = {
      manifestVersion: MANIFEST_VERSION,
      stage: options.stage,
      status: 'failed',
      startedAt: startedAt.toISOString(),
      finishedAt: finishedAt.toISOString(),
      durationMs: finishedAt.getTime() - startedAt.getTime(),
      params,
      inputs: await describeInputs(options.inputs ?? []),
      output: null,
      counts: {},
      reason: error instanceof Error ? error.message : String(error),
    };
    await writeJson(manifestPath, manifest);
    throw error;
  }

  await atomicWriteJsonl(options.output, rows);
  const finishedAt = new Date();
  const manifest: RunManifest = {
    manifestVersion: MANIFEST_VERSION,
    stage: options.stage,
    status: 'ok',
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    durationMs: finishedAt.getTime() - startedAt.getTime(),
    params,
    inputs: await describeInputs(options.inputs ?? []),
    output: await describeFile(options.output, rows.length),
    counts: options.counts ? options.counts(rows) : {},
  };
  await writeJson(manifestPath, manifest);

  return { rows, manifest, reused: false };
}

async function describeInputs(inputs: readonly string[]): Promise<StageFileRef[]> {
  const refs: StageFileRef[] = [];
  for (const path of inputs) {
    try {
      const info = await stat(path);
      refs.push({ path, sha256: await sha256File(path), bytes: info.size, rows: 0 });
    } catch {
      refs.push({ path, sha256: '', bytes: 0, rows: 0 });
    }
  }
  return refs;
}

async function tryReuse<T>(
  options: RunStageOptions<T>,
  manifestPath: string,
  params: Record<string, unknown>,
): Promise<RunStageResult<T> | null> {
  let previous: RunManifest;
  try {
    previous = await readJson<RunManifest>(manifestPath);
  } catch {
    return null;
  }
  if (previous.status !== 'ok' || previous.output?.path !== options.output) return null;
  if (previous.manifestVersion !== MANIFEST_VERSION) return null;
  if (!sameParams(previous.params, params)) return null;

  const inputs = await describeInputs(options.inputs ?? []);
  if (inputs.length !== previous.inputs.length) return null;
  for (const [index, ref] of inputs.entries()) {
    const before = previous.inputs[index]!;
    if (ref.path !== before.path || ref.sha256 !== before.sha256) return null;
  }

  try {
    const info = await stat(options.output);
    if (info.size !== previous.output.bytes) return null;
    if ((await sha256File(options.output)) !== previous.output.sha256) return null;
  } catch {
    return null;
  }

  const rows = await readJsonlValidated(options.output, options.schema);
  return { rows, manifest: previous, reused: true };
}

/**
 * A `skipped` manifest for a stage that had nothing to do (no provider
 * configured, no flagged rows). Keeps the run log complete without pretending
 * the stage produced rows.
 */
export async function recordSkippedStage(input: {
  stage: string;
  reason: string;
  inputs?: readonly string[];
  params?: Record<string, unknown>;
  manifestDir?: string;
}): Promise<RunManifest> {
  const now = new Date();
  const manifest: RunManifest = {
    manifestVersion: MANIFEST_VERSION,
    stage: input.stage,
    status: 'skipped',
    startedAt: now.toISOString(),
    finishedAt: now.toISOString(),
    durationMs: 0,
    params: input.params ?? {},
    inputs: await describeInputs(input.inputs ?? []),
    output: null,
    counts: {},
    reason: input.reason,
  };
  await writeJson(resolve(input.manifestDir ?? paths.manifests, `${input.stage}.json`), manifest);
  return manifest;
}

/** Writes raw text atomically; used for generated reports. */
export async function atomicWriteText(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temp = `${path}.tmp-${process.pid}-${Date.now()}`;
  try {
    await writeFile(temp, text, 'utf8');
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}
