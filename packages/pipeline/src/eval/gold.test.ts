import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { GoldRecordSchema, normalizeNameKey } from '@isnad/shared';
import { describe, expect, it } from 'vitest';

/**
 * Guards the hand-built gold set (issue M2-06).
 *
 * The eval numbers are only meaningful if the ground truth is internally
 * consistent. These checks are cheap and catch the two ways a hand edit breaks
 * it: a rawName that is no longer a verbatim slice of its isnad, and a split
 * that does not reconstruct the source text.
 */

const goldPath = resolve(import.meta.dirname, '../../../../data/gold/gold-50.jsonl');
const records = readFileSync(goldPath, 'utf8')
  .split('\n')
  .filter((line) => line.trim().length > 0)
  .map((line) => GoldRecordSchema.parse(JSON.parse(line)));

const flatten = (text: string): string => text.replace(/\s+/g, ' ').trim();

describe('gold-50', () => {
  it('has 50 records split 25 Bukhari / 25 Muslim', () => {
    expect(records).toHaveLength(50);
    expect(records.filter((row) => row.book === 'bukhari')).toHaveLength(25);
    expect(records.filter((row) => row.book === 'muslim')).toHaveLength(25);
  });

  it('reconstructs every source text from its two halves', () => {
    for (const row of records) {
      expect(flatten(`${row.isnadText} ${row.matnText}`)).toBe(flatten(row.arabicText));
    }
  });

  it('keeps every rawName a verbatim slice of the isnad', () => {
    for (const row of records) {
      for (const chain of row.chains) {
        for (const link of chain.links) {
          expect(row.isnadText, `${row.hadithId} → ${link.rawName}`).toContain(link.rawName);
        }
      }
    }
  });

  it('numbers links from 0 in reading order', () => {
    for (const row of records) {
      for (const chain of row.chains) {
        chain.links.forEach((link, index) => {
          expect(link.position, `${row.hadithId} ${chain.kind}`).toBe(index);
        });
      }
    }
  });

  it('never records the Prophet ﷺ as a narrator link', () => {
    for (const row of records) {
      for (const chain of row.chains) {
        for (const link of chain.links) {
          expect(normalizeNameKey(link.rawName)).not.toMatch(/^(?:النبي|رسول الله)$/);
        }
      }
    }
  });

  it('covers the strata the plan requires', () => {
    const chains = records.flatMap((row) => row.chains);
    const rowsWith = (stratum: string) => records.filter((row) => row.strata.includes(stratum as never));
    expect(rowsWith('tahwil').length).toBeGreaterThanOrEqual(8);
    expect(rowsWith('muallaq').length).toBeGreaterThanOrEqual(5);
    expect(rowsWith('mursal').length).toBeGreaterThanOrEqual(3);
    expect(rowsWith('similar-names').length).toBeGreaterThanOrEqual(5);
    expect(rowsWith('collective').length).toBeGreaterThanOrEqual(5);
    // every declared stratum must show up as a chain kind where it has one
    expect(chains.filter((chain) => chain.kind === 'muallaq').length).toBeGreaterThanOrEqual(5);
    expect(chains.filter((chain) => chain.kind === 'mursal').length).toBeGreaterThanOrEqual(3);
  });

  it('keeps each chain in reading order inside the isnad', () => {
    const strip = (text: string): string => text.replace(/\s+/g, ' ').trim();
    for (const row of records) {
      for (const chain of row.chains) {
        let cursor = 0;
        for (const link of chain.links) {
          const at = strip(row.isnadText).indexOf(strip(link.rawName), cursor);
          expect(at, `${row.hadithId}: ${link.rawName} out of order`).toBeGreaterThanOrEqual(0);
          cursor = at + strip(link.rawName).length;
        }
      }
    }
  });

  it('does not claim a stratum its chains contradict', () => {
    for (const row of records) {
      const kinds = new Set(row.chains.map((chain) => chain.kind));
      if (row.strata.includes('muallaq')) expect(kinds.has('muallaq'), row.hadithId).toBe(true);
      if (row.strata.includes('mursal')) expect(kinds.has('mursal'), row.hadithId).toBe(true);
      // a tahwil row is one whose branches are divided by «ح»; every branch is a tahwil chain
      if (row.strata.includes('tahwil')) expect([...kinds], row.hadithId).toEqual(['tahwil']);
    }
  });

  it('writes a note for every record', () => {
    for (const row of records) {
      expect(row.notes.trim().length, `${row.hadithId} has no note`).toBeGreaterThan(0);
    }
  });

  it('flags uncertain rows with a reason, and only those', () => {
    for (const row of records) {
      if (row.needsReview) {
        expect(row.reviewReasons.length, `${row.hadithId} flagged without a reason`).toBeGreaterThan(0);
      } else {
        expect(row.reviewReasons, `${row.hadithId} has reasons but is not flagged`).toEqual([]);
      }
    }
    // the flag must stay rare enough to be meaningful, and the owner asked for it to exist
    const flagged = records.filter((row) => row.needsReview);
    expect(flagged.length).toBeGreaterThan(0);
    expect(flagged.length).toBeLessThanOrEqual(10);
  });

  it('names a reviewer for every record', () => {
    for (const row of records) {
      expect(row.reviewer.trim().length).toBeGreaterThan(0);
      expect(row.reviewedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  it('uses unique hadith ids', () => {
    expect(new Set(records.map((row) => row.hadithId)).size).toBe(records.length);
  });
});
