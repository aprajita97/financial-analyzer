import { useCallback, useEffect, useMemo, useState } from 'react';
import { useMetricView } from '@databricks/appkit-ui/react';
import { METRIC_KEY, type Dim, type Measure, type PivotLayout } from './fields';

/**
 * One metric-view query per grouping level (row depth i × column depth j).
 * Every subtotal is computed by the warehouse, so non-additive measures
 * (Variance %, Avg Rate, Active Clients) are exact at every level — unlike a
 * client-side pivot that sums leaf cells.
 */

export const LEAF_ROW_LIMIT = 20000;
const SEP = '\u0001';

type Row = Record<string, string | null>;

export interface LevelSpec {
  sig: string;
  i: number; // row depth
  j: number; // column depth
  dims: Dim[];
}

interface LevelResult {
  data: Row[] | null;
  loading: boolean;
  error: string | null;
}

// MetricFilter shape accepted by the analytics route
type Leaf = { member: Dim; operator: 'in'; values: string[] };
export type MetricFilterTree = Leaf | { and: Leaf[] };

export function buildFilter(layout: PivotLayout): MetricFilterTree | undefined {
  const leaves: Leaf[] = layout.filters
    .filter((f) => f.values.length > 0)
    .map((f) => ({ member: f.member, operator: 'in' as const, values: f.values }));
  if (leaves.length === 0) return undefined;
  if (leaves.length === 1) return leaves[0];
  return { and: leaves };
}

export function cellToString(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'bigint') return String(v);
  return JSON.stringify(v);
}

function toRows(data: unknown): Row[] | null {
  if (!Array.isArray(data)) return null;
  return data.map((r: unknown) => {
    const out: Row = {};
    if (r && typeof r === 'object') {
      for (const [k, v] of Object.entries(r as Record<string, unknown>)) out[k] = cellToString(v);
    }
    return out;
  });
}

/** Headless component: runs one level query and reports back. Remounted (via key) on spec change. */
function LevelQuery({
  spec,
  measures,
  filter,
  onResult,
}: {
  spec: LevelSpec;
  measures: Measure[];
  filter: MetricFilterTree | undefined;
  onResult: (sig: string, r: LevelResult) => void;
}) {
  const { data, loading, error } = useMetricView(METRIC_KEY, {
    measures,
    dimensions: spec.dims,
    filter,
    limit: LEAF_ROW_LIMIT,
  });
  useEffect(() => {
    onResult(spec.sig, { data: toRows(data), loading, error });
  }, [spec.sig, data, loading, error, onResult]);
  return null;
}

export function levelSpecs(layout: PivotLayout, filterSig: string): LevelSpec[] {
  const specs: LevelSpec[] = [];
  for (let i = 0; i <= layout.rows.length; i++) {
    for (let j = 0; j <= layout.columns.length; j++) {
      const dims = [...layout.rows.slice(0, i), ...layout.columns.slice(0, j)];
      specs.push({
        i,
        j,
        dims,
        sig: JSON.stringify({ dims, m: layout.measures, f: filterSig }),
      });
    }
  }
  return specs;
}

export interface PivotCellIndex {
  /** value for (row prefix at depth i, column prefix at depth j, measure) */
  get(i: number, rowPrefix: string[], j: number, colPrefix: string[], m: Measure): string | null;
}

export interface PivotData {
  queries: React.ReactNode;
  loading: boolean;
  error: string | null;
  /** All leaf row tuples (depth = rows.length) */
  rowTuples: string[][];
  /** All leaf column tuples (depth = columns.length) */
  colTuples: string[][];
  index: PivotCellIndex;
  truncated: boolean;
  queryCount: number;
}

const keyOf = (parts: (string | null)[]) => parts.map((p) => p ?? '∅').join(SEP);

export function usePivotData(layout: PivotLayout): PivotData {
  const filter = useMemo(() => buildFilter(layout), [layout]);
  const filterSig = JSON.stringify(filter ?? null);
  const specs = useMemo(() => levelSpecs(layout, filterSig), [layout, filterSig]);
  const [results, setResults] = useState<Record<string, LevelResult>>({});

  const onResult = useCallback((sig: string, r: LevelResult) => {
    setResults((prev) => {
      const old = prev[sig];
      if (old && old.data === r.data && old.loading === r.loading && old.error === r.error) return prev;
      return { ...prev, [sig]: r };
    });
  }, []);

  const hasMeasures = layout.measures.length > 0;

  const queries = hasMeasures
    ? specs.map((s) => (
        <LevelQuery key={s.sig} spec={s} measures={layout.measures} filter={filter} onResult={onResult} />
      ))
    : null;

  const computed = useMemo<Omit<PivotData, 'queries'>>(() => {
    const R = layout.rows.length;
    const C = layout.columns.length;
    const current = specs.map((s) => results[s.sig]);
    const loading = !hasMeasures ? false : current.some((r) => !r || r.loading);
    const error = current.find((r) => r?.error)?.error ?? null;

    // index: "i|j" -> Map(rowKey SEP SEP colKey -> row)
    const maps = new Map<string, Map<string, Row>>();
    for (const s of specs) {
      const res = results[s.sig];
      if (!res?.data) continue;
      const m = new Map<string, Row>();
      for (const row of res.data) {
        const rk = keyOf(layout.rows.slice(0, s.i).map((d) => row[d] ?? null));
        const ck = keyOf(layout.columns.slice(0, s.j).map((d) => row[d] ?? null));
        m.set(`${rk}${SEP}${SEP}${ck}`, row);
      }
      maps.set(`${s.i}|${s.j}`, m);
    }

    const leafRows = specs.find((s) => s.i === R && s.j === 0);
    const leafCols = specs.find((s) => s.i === 0 && s.j === C);
    const leafRowData = leafRows ? (results[leafRows.sig]?.data ?? []) : [];
    const leafColData = leafCols ? (results[leafCols.sig]?.data ?? []) : [];
    const rowTuples = R === 0 ? [] : leafRowData.map((r) => layout.rows.map((d) => r[d] ?? '∅'));
    const colTuples = C === 0 ? [] : leafColData.map((r) => layout.columns.map((d) => r[d] ?? '∅'));
    const cmp = (a: string[], b: string[]) => {
      for (let k = 0; k < a.length; k++) {
        const c = a[k].localeCompare(b[k], 'en', { numeric: true });
        if (c !== 0) return c;
      }
      return 0;
    };
    colTuples.sort(cmp);

    const leafLeaf = specs.find((s) => s.i === R && s.j === C);
    const truncated = specs.some((s) => (results[s.sig]?.data?.length ?? 0) >= LEAF_ROW_LIMIT) && !!leafLeaf;

    const index: PivotCellIndex = {
      get(i, rowPrefix, j, colPrefix, m) {
        const map = maps.get(`${i}|${j}`);
        if (!map) return null;
        const row = map.get(`${keyOf(rowPrefix)}${SEP}${SEP}${keyOf(colPrefix)}`);
        return row ? (row[m] ?? null) : null;
      },
    };

    return {
      loading,
      error,
      rowTuples,
      colTuples,
      index,
      truncated,
      queryCount: hasMeasures ? specs.length : 0,
    };
  }, [results, specs, layout, hasMeasures]);

  return { ...computed, queries };
}

/** Human-readable SQL for the most detailed level, mirroring what the AppKit metric route sends. */
export function previewSql(layout: PivotLayout, fqn: string): string {
  const q = (s: string) => `\`${s}\``;
  const dims = [...layout.rows, ...layout.columns];
  const select = [...layout.measures.map((m) => `MEASURE(${q(m)}) AS ${q(m)}`), ...dims.map(q)].join(',\n       ');
  const where = layout.filters
    .filter((f) => f.values.length > 0)
    .map((f) => `${q(f.member)} IN (${f.values.map((v) => `'${v.replace(/'/g, "''")}'`).join(', ')})`);
  return [
    `SELECT ${select}`,
    `FROM ${fqn.split('.').map(q).join('.')}`,
    where.length ? `WHERE ${where.join('\n  AND ')}` : null,
    'GROUP BY ALL',
    `LIMIT ${LEAF_ROW_LIMIT}`,
  ]
    .filter(Boolean)
    .join('\n');
}
