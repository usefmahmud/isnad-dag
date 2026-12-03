import { describe, expect, it } from 'vitest';

import {
  ChainExtractionSchema,
  ChainLinkSchema,
  GraphResponseSchema,
  HadithRecordSchema,
  MatnListQuerySchema,
} from './index';

describe('ChainExtractionSchema', () => {
  it('accepts a verbatim extraction with a tahwil branch', () => {
    const extraction = {
      isnad_text:
        'حدثنا الحميدي عبد الله بن الزبير قال حدثنا سفيان قال حدثنا يحيى بن سعيد الأنصاري عن محمد بن إبراهيم التيمي عن علقمة بن وقاص الليثي عن عمر بن الخطاب رضي الله عنه',
      matn_text: 'قال سمعت رسول الله ﷺ يقول: إنما الأعمال بالنيات',
      chains: [
        {
          kind: 'tahwil',
          links: [
            { raw_name: 'الحميدي عبد الله بن الزبير', transmission_term: 'حدثنا' },
            { raw_name: 'سفيان', transmission_term: 'حدثنا' },
            { raw_name: 'يحيى بن سعيد الأنصاري', transmission_term: 'عن' },
            { raw_name: 'محمد بن إبراهيم التيمي', transmission_term: 'عن' },
            { raw_name: 'علقمة بن وقاص الليثي', transmission_term: 'عن' },
            { raw_name: 'عمر بن الخطاب', transmission_term: 'عن' },
          ],
        },
      ],
      confidence: 0.93,
      notes: null,
    };

    const parsed = ChainExtractionSchema.parse(extraction);

    expect(parsed.chains).toHaveLength(1);
    expect(parsed.chains[0]?.links[0]?.raw_name).toBe('الحميدي عبد الله بن الزبير');
    expect(parsed.chains[0]?.links.at(-1)?.transmission_term).toBe('عن');
  });

  it('rejects an unknown chain kind', () => {
    const result = ChainExtractionSchema.safeParse({
      isnad_text: 'حدثنا فلان عن فلان',
      matn_text: 'متن',
      chains: [{ kind: 'daif', links: [{ raw_name: 'فلان', transmission_term: null }] }],
      confidence: 0.5,
      notes: null,
    });

    expect(result.success).toBe(false);
  });

  it('rejects a confidence outside 0..1 and a missing raw name', () => {
    expect(
      ChainExtractionSchema.safeParse({
        isnad_text: 'a',
        matn_text: 'b',
        chains: [{ kind: 'main', links: [{ raw_name: 'فلان', transmission_term: null }] }],
        confidence: 1.5,
        notes: null,
      }).success,
    ).toBe(false);

    expect(
      ChainExtractionSchema.safeParse({
        isnad_text: 'a',
        matn_text: 'b',
        chains: [{ kind: 'main', links: [{ raw_name: '', transmission_term: null }] }],
        confidence: 0.9,
        notes: null,
      }).success,
    ).toBe(false);
  });

  it('rejects an extraction with no chains at all', () => {
    expect(
      ChainExtractionSchema.safeParse({
        isnad_text: 'a',
        matn_text: 'b',
        chains: [],
        confidence: 0.9,
        notes: 'rules could not split this text',
      }).success,
    ).toBe(false);
  });
});

describe('HadithRecordSchema', () => {
  const record = {
    id: 'bukhari:1',
    book: 'bukhari',
    number: '1',
    arabicText: 'إنما الأعمال بالنيات',
    isnadText: 'حدثنا الحميدي',
    matnText: 'إنما الأعمال بالنيات',
    matnNormalized: 'انما الاعمال بالنيات',
    clusterId: null,
  };

  it('accepts a record with an unparsed cluster id', () => {
    expect(HadithRecordSchema.parse(record).clusterId).toBeNull();
  });

  it('rejects a book outside the two collections', () => {
    expect(HadithRecordSchema.safeParse({ ...record, book: 'tirmidhi' }).success).toBe(false);
  });

  it('rejects an empty arabicText', () => {
    expect(HadithRecordSchema.safeParse({ ...record, arabicText: '' }).success).toBe(false);
  });
});

describe('ChainLinkSchema', () => {
  const link = {
    position: 0,
    narratorId: null,
    rawName: 'الحميدي عبد الله بن الزبير',
    transmissionTerm: 'حدثنا',
    confidence: 1,
  };

  it('defaults needsReview to false', () => {
    const parsed = ChainLinkSchema.parse(link);

    expect(parsed.needsReview).toBe(false);
    expect(parsed.narratorId).toBeNull();
  });

  it('rejects a negative position', () => {
    expect(ChainLinkSchema.safeParse({ ...link, position: -1 }).success).toBe(false);
  });

  it('rejects a confidence above 1', () => {
    expect(ChainLinkSchema.safeParse({ ...link, confidence: 1.2 }).success).toBe(false);
  });
});

describe('GraphResponseSchema', () => {
  const graph = {
    clusterId: 7,
    title: 'إنما الأعمال بالنيات',
    nodes: [
      { id: 'root:prophet', label: 'النبي ﷺ' },
      { id: 'n:12', label: 'عمر بن الخطاب', isCompanion: true, tabaqa: 1 },
      { id: 'n:34', label: 'علقمة بن وقاص', isMadar: true },
      { id: 'src:bukhari', label: 'البخاري' },
    ],
    edges: [
      {
        from: 'root:prophet',
        to: 'n:12',
        hadithIds: [1, 2],
        terms: ['عن'],
        kind: 'connected',
        confidence: 0.97,
      },
      {
        from: 'n:34',
        to: 'src:bukhari',
        hadithIds: [1],
        terms: ['حدثنا'],
        kind: 'muallaq',
        confidence: 0.6,
      },
    ],
  };

  it('accepts a two-path graph with a shared narrator and a muallaq edge', () => {
    const parsed = GraphResponseSchema.parse(graph);

    expect(parsed.nodes).toHaveLength(4);
    expect(parsed.edges[1]?.kind).toBe('muallaq');
  });

  it('rejects a node without a label', () => {
    const result = GraphResponseSchema.safeParse({
      ...graph,
      nodes: [{ id: 'n:1', label: '' }],
    });

    expect(result.success).toBe(false);
  });
});

describe('MatnListQuerySchema', () => {
  it('coerces paging params and applies defaults', () => {
    expect(MatnListQuerySchema.parse({})).toEqual({ page: 1, limit: 20 });
    expect(MatnListQuerySchema.parse({ page: '3', limit: '50' })).toEqual({
      page: 3,
      limit: 50,
    });
  });

  it('rejects an oversized page and an unknown book', () => {
    expect(MatnListQuerySchema.safeParse({ limit: '1000' }).success).toBe(false);
    expect(MatnListQuerySchema.safeParse({ book: 'malik' }).success).toBe(false);
  });
});
