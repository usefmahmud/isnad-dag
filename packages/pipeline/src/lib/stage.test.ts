import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { runStage } from './stage';

const RowSchema = z.object({ id: z.string(), kind: z.enum(['a', 'b']) });
type Row = z.infer<typeof RowSchema>;

const tempDirs: string[] = [];

async function scratch(): Promise<{ dir: string; output: string; manifestDir: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'isnad-stage-'));
  tempDirs.push(dir);
  return {
    dir,
    output: join(dir, 'out', 'rows.jsonl'),
    manifestDir: join(dir, 'out', 'manifests'),
  };
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('runStage', () => {
  it('writes rows atomically and records a manifest with counts', async () => {
    const { output, manifestDir } = await scratch();
    let calls = 0;

    const result = await runStage<Row>({
      stage: 'demo',
      output,
      manifestDir,
      schema: RowSchema,
      produce: async () => {
        calls += 1;
        return [
          { id: '1', kind: 'a' },
          { id: '2', kind: 'b' },
        ];
      },
      counts: (rows) => ({
        rows: rows.length,
        a: rows.filter((row) => row.kind === 'a').length,
      }),
    });

    expect(calls).toBe(1);
    expect(result.reused).toBe(false);
    expect(result.manifest.status).toBe('ok');
    expect(result.manifest.counts).toEqual({ rows: 2, a: 1 });
    expect(result.manifest.output?.rows).toBe(2);

    const lines = (await readFile(output, 'utf8')).trim().split('\n');
    expect(lines).toHaveLength(2);

    // No temp file survives the rename.
    const files = await readdir(join(output, '..'));
    expect(files.filter((name) => name.includes('.tmp-'))).toEqual([]);
  });

  it('reuses the output when inputs and params are unchanged', async () => {
    const { output, manifestDir } = await scratch();
    let calls = 0;
    const produce = async (): Promise<Row[]> => {
      calls += 1;
      return [{ id: String(calls), kind: 'a' }];
    };
    const base = { stage: 'demo', output, manifestDir, schema: RowSchema, produce };

    const first = await runStage(base);
    const second = await runStage(base);

    expect(calls).toBe(1);
    expect(second.reused).toBe(true);
    expect(second.rows).toEqual(first.rows);
  });

  it('recomputes when a param changes, and when force is set', async () => {
    const { output, manifestDir } = await scratch();
    let calls = 0;
    const produce = async (): Promise<Row[]> => {
      calls += 1;
      return [{ id: String(calls), kind: 'a' }];
    };
    const base = { stage: 'demo', output, manifestDir, schema: RowSchema, produce };

    await runStage({ ...base, params: { threshold: 0.9 } });
    await runStage({ ...base, params: { threshold: 0.8 } });
    await runStage({ ...base, params: { threshold: 0.8 }, force: true });

    expect(calls).toBe(3);
  });

  it('fails before writing when a row breaks the contract', async () => {
    const { output, manifestDir } = await scratch();

    await expect(
      runStage<Row>({
        stage: 'demo',
        output,
        manifestDir,
        schema: RowSchema,
        // The cast is the point: a broken producer must be caught here.
        produce: async () => [{ id: '1', kind: 'c' } as unknown as Row],
      }),
    ).rejects.toThrow(/row 1 violates the contract/);

    const manifest = JSON.parse(
      await readFile(join(manifestDir, 'demo.json'), 'utf8'),
    ) as { status: string; reason: string };
    expect(manifest.status).toBe('failed');
    expect(manifest.reason).toMatch(/kind/);
    await expect(readFile(output, 'utf8')).rejects.toThrow();
  });
});
