// A small stateful stand-in for the supabase-js query builder, for the
// Sleipnir action tests. Supports the calls those modules make: select, eq, in,
// is, gte, lte, order, limit, range, single, maybeSingle, insert, upsert, update.
type Row = Record<string, unknown>;
type Filter = (r: Row) => boolean;

export type FakeDb = { from: (table: string) => unknown; tables: Record<string, Row[]> };

/** `unique` lists, per table, columns whose non-null values must be unique (an insert violating one fails 23505). */
export function fakeDb(seed: Record<string, Row[]> = {}, unique: Record<string, string[]> = { sleipnir_chat: ['client_id'] }): FakeDb {
  const tables: Record<string, Row[]> = Object.fromEntries(Object.entries(seed).map(([k, v]) => [k, v.map((r) => ({ ...r }))]));
  const ids: Record<string, number> = {};
  const rowsOf = (t: string) => (tables[t] ??= []);

  const from = (table: string) => {
    const filters: Filter[] = [];
    let op: { kind: 'select' | 'insert' | 'upsert' | 'update'; payload?: Row[]; conflict?: string[]; patch?: Row } = { kind: 'select' };
    let returning = false;
    let mode: 'many' | 'single' | 'maybe' = 'many';
    let range: [number, number] | null = null;
    let limit: number | null = null;
    let orderBy: [string, boolean] | null = null;

    const run = (): { data: unknown; error: { message: string; code?: string } | null } => {
      let out: Row[] = [];
      if (op.kind === 'insert') {
        for (const r of op.payload!) {
          for (const col of unique[table] ?? []) {
            if (r[col] != null && rowsOf(table).some((x) => x[col] === r[col])) return { data: null, error: { message: 'duplicate key', code: '23505' } };
          }
        }
        for (const r of op.payload!) {
          const row = { id: (ids[table] = (ids[table] ?? 0) + 1), created_at: new Date(1_700_000_000_000 + ids[table] * 1000).toISOString(), ...r };
          rowsOf(table).push(row);
          out.push(row);
        }
      } else if (op.kind === 'upsert') {
        for (const r of op.payload!) {
          const hit = rowsOf(table).find((x) => op.conflict!.every((c) => x[c] === r[c]));
          if (hit) { Object.assign(hit, r); out.push(hit); } else { const row = { ...r }; rowsOf(table).push(row); out.push(row); }
        }
      } else if (op.kind === 'update') {
        out = rowsOf(table).filter((r) => filters.every((f) => f(r)));
        for (const r of out) Object.assign(r, op.patch);
      } else {
        out = rowsOf(table).filter((r) => filters.every((f) => f(r)));
        if (orderBy) {
          const [k, asc] = orderBy;
          out = [...out].sort((a, b) => (String(a[k]) < String(b[k]) ? -1 : String(a[k]) > String(b[k]) ? 1 : 0) * (asc ? 1 : -1));
        }
        if (range) out = out.slice(range[0], range[1] + 1);
        if (limit !== null) out = out.slice(0, limit);
      }
      if (op.kind !== 'select' && !returning) return { data: null, error: null };
      const copy = out.map((r) => ({ ...r }));
      if (mode === 'single') return copy.length === 1 ? { data: copy[0], error: null } : { data: null, error: { message: `expected one row, got ${copy.length}` } };
      if (mode === 'maybe') return { data: copy[0] ?? null, error: null };
      return { data: copy, error: null };
    };

    const b: Record<string, unknown> = {
      select: () => ((returning = true), b),
      eq: (k: string, v: unknown) => (filters.push((r) => r[k] === v), b),
      in: (k: string, v: unknown[]) => (filters.push((r) => v.includes(r[k])), b),
      is: (k: string, v: unknown) => (filters.push((r) => (r[k] ?? null) === v), b),
      gte: (k: string, v: unknown) => (filters.push((r) => String(r[k]) >= String(v)), b),
      lte: (k: string, v: unknown) => (filters.push((r) => String(r[k]) <= String(v)), b),
      order: (k: string, o?: { ascending?: boolean }) => ((orderBy = [k, o?.ascending !== false]), b),
      limit: (n: number) => ((limit = n), b),
      range: (a: number, z: number) => ((range = [a, z]), b),
      single: () => ((mode = 'single'), b),
      maybeSingle: () => ((mode = 'maybe'), b),
      insert: (rows: Row | Row[]) => ((op = { kind: 'insert', payload: Array.isArray(rows) ? rows : [rows] }), b),
      upsert: (rows: Row | Row[], o?: { onConflict?: string }) =>
        ((op = { kind: 'upsert', payload: Array.isArray(rows) ? rows : [rows], conflict: (o?.onConflict ?? 'id').split(',') }), b),
      update: (patch: Row) => ((op = { kind: 'update', patch }), b),
      then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(run()).then(ok, bad),
    };
    return b;
  };
  return { from, tables };
}
