import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';

/** The latest viking_docs_coll_check in the migrations: the collections the database accepts. */
function allowedColls(): string[] {
  const dir = 'supabase/migrations';
  const last = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()
    .map((f) => readFileSync(`${dir}/${f}`, 'utf8'))
    .filter((s) => s.includes('add constraint viking_docs_coll_check')).pop() ?? '';
  const list = last.slice(last.indexOf('add constraint viking_docs_coll_check')).match(/\(coll in\s*\(([^)]*)\)/)?.[1] ?? '';
  return [...list.matchAll(/'([^']+)'/g)].map((m) => m[1]);
}

describe('viking_docs collections', () => {
  it("accepts the widget key's collection", () => {
    expect(allowedColls()).toContain('widget');
  });

  it('still accepts every earlier collection', () => {
    expect(allowedColls()).toEqual(expect.arrayContaining(
      ['settings', 'weights', 'waist', 'nutrition', 'recovery', 'workouts', 'rides', 'cycle', 'benchmarks', 'garmin_in', 'plan']));
  });

  it('keeps one row per widget-key hash', () => {
    const sql = readdirSync('supabase/migrations').map((f) => readFileSync(`supabase/migrations/${f}`, 'utf8')).join('\n');
    expect(sql).toMatch(/create unique index[^;]*viking_docs[^;]*\(\(data->>'hash'\)\)[^;]*where coll = 'widget'/i);
  });
});
