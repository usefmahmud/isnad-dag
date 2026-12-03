import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

import type { z } from 'zod';

import { readJson } from '../io';
import { paths } from '../paths';
import { sha256File } from '../stage';

/**
 * A stage whose output is **one JSON file** rather than a JSONL row stream.
 *
 * `lib/stage.ts` writes rows; `clusters.json` and `rijal.json` are single
 * documents with statistics and a digest, so they need their own harness. The
 * guarantees are the same three M2 relies on — atomic write, input-hash based
 * reuse, contract validation before the file is replaced — plus a recorded
 * `llmCalls` count, which the M4 gate asserts is `0` (test plan §3, M4.9).
 */

export const JSON_MANIFEST_VERSION = 1;

export interface JsonStageFileRef {
  path: string;
  sha256: string;
  bytes: number;
}

export interface JsonStageManifest {
  manifestVersion: number;
  stage: string;
  status: 'ok' | 'failed';
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  params: Record<string, unknown>;
  inputs: JsonStageFileRef[];
  output: JsonStageFileRef | null;
  counts: Record<string, number>;
  /** Zero for every M4 stage; the gate reads this field, not a promise. */
  llmCalls: number;
  reason?: string;
}

export interface RunJsonStageOptions<T> {
  stage: string;
  inputs: readonly string[];
  output: string;
  params: Record<string, unknown>;
  schema: z.ZodType<T>;
  produce: () => Promise<T>;
  counts?: (value: T) => Record<string, number>;
  llmCalls?: number;
  force?: boolean;
  manifestDir?: string;
}

export interface RunJsonStageResult<T> {
  value: T;
  manifest: JsonStageManifest;
  reused: boolean;
}

async function describeFile(path: string): Promise<JsonStageFileRef> {
  const info = await stat(path);
  return { path, sha256: await sha256File(path), bytes: info.size };
}

async function atomicWriteJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temp = `${path}.tmp-${process.pid}-${Date.now()}`;
  try {
    await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

export async function runJsonStage<T>(options: RunJsonStageOptions<T>): Promise<RunJsonStageResult<T>> {
  const manifestDir = options.manifestDir ?? paths.manifests;
  const manifestPath = resolve(manifestDir, `${options.stage}.json`);
  const startedAt = new Date();

  if (!options.force) {
    const reused = await tryReuse(options, manifestPath);
    if (reused) return reused;
  }

  let value: T;
  try {
    value = await options.produce();
    const parsed = options.schema.safeParse(value);
    if (!parsed.success) {
      const issues = parsed.error.issues
        .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
        .join('; ');
      throw new Error(`${options.stage}: output violates the contract — ${issues}`);
    }
    value = parsed.data;
  } catch (error) {
    const finishedAt = new Date();
    const manifest: JsonStageManifest = {
      manifestVersion: JSON_MANIFEST_VERSION,
      stage: options.stage,
      status: 'failed',
      startedAt: startedAt.toISOString(),
      finishedAt: finishedAt.toISOString(),
      durationMs: finishedAt.getTime() - startedAt.getTime(),
      params: options.params,
      inputs: await describeInputs(options.inputs),
      output: null,
      counts: {},
      llmCalls: options.llmCalls ?? 0,
      reason: error instanceof Error ? error.message : String(error),
    };
    await mkdir(manifestDir, { recursive: true });
    await atomicWriteJson(manifestPath, manifest);
    throw error;
  }

  await atomicWriteJson(options.output, value);
  const finishedAt = new Date();
  const manifest: JsonStageManifest = {
    manifestVersion: JSON_MANIFEST_VERSION,
    stage: options.stage,
    status: 'ok',
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    durationMs: finishedAt.getTime() - startedAt.getTime(),
    params: options.params,
    inputs: await describeInputs(options.inputs),
    output: await describeFile(options.output),
    counts: options.counts ? options.counts(value) : {},
    llmCalls: options.llmCalls ?? 0,
  };
  await mkdir(manifestDir, { recursive: true });
  await atomicWriteJson(manifestPath, manifest);
  return { value, manifest, reused: false };
}

async function describeInputs(inputs: readonly string[]): Promise<JsonStageFileRef[]> {
  const refs: JsonStageFileRef[] = [];
  for (const path of inputs) {
    try {
      refs.push(await describeFile(path));
    } catch {
      refs.push({ path, sha256: '', bytes: 0 });
    }
  }
  return refs;
}

async function tryReuse<T>(
  options: RunJsonStageOptions<T>,
  manifestPath: string,
): Promise<RunJsonStageResult<T> | null> {
  let previous: JsonStageManifest;
  try {
    previous = await readJson<JsonStageManifest>(manifestPath);
  } catch {
    return null;
  }
  if (previous.status !== 'ok' || previous.manifestVersion !== JSON_MANIFEST_VERSION) return null;
  if (previous.output?.path !== options.output) return null;
  if (JSON.stringify(previous.params) !== JSON.stringify(options.params)) return null;

  const inputs = await describeInputs(options.inputs);
  if (inputs.length !== previous.inputs.length) return null;
  for (const [index, ref] of inputs.entries()) {
    if (ref.path !== previous.inputs[index]?.path || ref.sha256 !== previous.inputs[index]?.sha256) {
      return null;
    }
  }

  try {
    const current = await describeFile(options.output);
    if (current.sha256 !== previous.output.sha256) return null;
  } catch {
    return null;
  }

  const parsed = options.schema.safeParse(JSON.parse(await readFile(options.output, 'utf8')));
  if (!parsed.success) return null;
  return { value: parsed.data, manifest: previous, reused: true };
}
