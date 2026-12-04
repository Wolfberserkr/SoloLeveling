import { describe, expect, it } from 'vitest';
import { mergeWeighIns, parseWeighIns } from '../supabase/functions/_shared/huginn/weights.ts';

describe('mergeWeighIns', () => {
  it('review focus 5: never overwrites a weight the owner typed; rounds to 0.1 kg', () => {
    const out = mergeWeighIns(
      { '2026-12-01': { date: '2026-12-01', kg: 99.4 } },
      [{ date: '2026-12-01', kg: 98.0 }, { date: '2026-12-02', kg: 98.26 }],
    );
    expect(out).toEqual([{ docId: '2026-12-02', data: { date: '2026-12-02', kg: 98.3 } }]);
  });

  it('two incoming values for one date: the later one wins', () => {
    const out = mergeWeighIns({}, [{ date: '2026-12-03', kg: 97.1 }, { date: '2026-12-03', kg: 96.84 }]);
    expect(out).toEqual([{ docId: '2026-12-03', data: { date: '2026-12-03', kg: 96.8 } }]);
  });

  it('an existing doc under another id but the same date also counts as existing', () => {
    const out = mergeWeighIns({ legacy: { date: '2026-12-01', kg: 99.4 } }, [{ date: '2026-12-01', kg: 98 }]);
    expect(out).toEqual([]);
  });

  it('results are sorted by date', () => {
    const out = mergeWeighIns({}, [{ date: '2026-12-05', kg: 97 }, { date: '2026-12-04', kg: 97.5 }]);
    expect(out.map((x) => x.docId)).toEqual(['2026-12-04', '2026-12-05']);
  });
});

describe('parseWeighIns', () => {
  it('accepts well-formed weigh-ins', () => {
    expect(parseWeighIns([{ date: '2026-12-04', kg: 98.2 }])).toEqual([{ date: '2026-12-04', kg: 98.2 }]);
  });

  it('rejects a non-array, bad dates and implausible weights', () => {
    expect(() => parseWeighIns(null)).toThrow();
    expect(() => parseWeighIns([{ date: '4 Dec', kg: 98 }])).toThrow();
    expect(() => parseWeighIns([{ date: '2026-12-04', kg: 'heavy' }])).toThrow();
    expect(() => parseWeighIns([{ date: '2026-12-04', kg: 5 }])).toThrow();
    expect(() => parseWeighIns([{ date: '2026-12-04', kg: Number.NaN }])).toThrow();
  });

  it('rejects an oversized batch', () => {
    const many = Array.from({ length: 1001 }, () => ({ date: '2026-12-04', kg: 98 }));
    expect(() => parseWeighIns(many)).toThrow();
  });
});
