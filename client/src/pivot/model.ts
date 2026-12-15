// Pure pivot logic (no React): layout moves, row tree, visible rows for outline / tabular
// layouts, column headers with subtotals, and the export grid used by Excel and CSV.
// No numbers are calculated here: every value, including every subtotal, comes from the
// warehouse (one metric-view query per grouping level, see usePivotData.tsx).
import {
  MAX_COLUMN_DIMS,
  MAX_MEASURES,
  MAX_ROW_DIMS,
  isDim,
  isMeasure,
  measureDef,
  type DisplayOptions,
  type HierarchyDef,
  type Measure,
  type PivotLayout,
} from './fields';
import type { PivotCellIndex } from './usePivotData';

export const SEP = '\u0001';
export type Zone = 'rows' | 'columns' | 'measures' | 'filters';

// ------------------------------------------------------------------ layout moves
/** Moves `field` into `zone` (before `beforeField`, if given), or removes it (zone 'list').
 * A dimension is on rows or columns at most once. A move that breaks a limit is ignored. */
export function moveField(layout: PivotLayout, field: string, zone: Zone | 'list', beforeField?: string): PivotLayout {
  const next: PivotLayout = {
    rows: layout.rows.filter((f) => f !== field),
    columns: layout.columns.filter((f) => f !== field),
    measures: layout.measures.filter((f) => f !== field),
    filters: layout.filters,
  };
  if (zone === 'list') return next;
  if (zone === 'filters') {
    if (!isDim(field) || layout.filters.some((f) => f.member === field)) return layout;
    return { ...layout, filters: [...layout.filters, { member: field, values: [] }] };
  }
  const insert = <T extends string>(arr: T[], item: T): T[] => {
    const at = beforeField ? arr.indexOf(beforeField as T) : -1;
    const copy = [...arr];
    copy.splice(at < 0 ? copy.length : at, 0, item);
    return copy;
  };
  if (zone === 'measures') {
    if (!isMeasure(field) || next.measures.length >= MAX_MEASURES) return layout;
    return { ...next, measures: insert(next.measures, field) };
  }
  if (!isDim(field)) return layout;
  if (zone === 'rows') {
    if (next.rows.length >= MAX_ROW_DIMS) return layout;
    return { ...next, rows: insert(next.rows, field) };
  }
  if (next.columns.length >= MAX_COLUMN_DIMS) return layout;
  return { ...next, columns: insert(next.columns, field) };
}

/** Places every level of a hierarchy on rows or columns, top level first, in one block (levels
 * already placed elsewhere move along). Ignored when the levels do not fit the zone's limit. */
export function placeHierarchy(layout: PivotLayout, h: HierarchyDef, zone: 'rows' | 'columns', beforeField?: string): PivotLayout {
  const levels = h.levels;
  const without: PivotLayout = {
    ...layout,
    rows: layout.rows.filter((d) => !levels.includes(d)),
    columns: layout.columns.filter((d) => !levels.includes(d)),
  };
  const target = without[zone];
  const limit = zone === 'rows' ? MAX_ROW_DIMS : MAX_COLUMN_DIMS;
  if (target.length + levels.length > limit) return layout;
  const at = beforeField && isDim(beforeField) ? target.indexOf(beforeField) : -1;
  const copy = [...target];
  copy.splice(at < 0 ? copy.length : at, 0, ...levels);
  return { ...without, [zone]: copy };
}

export function swapAxes(layout: PivotLayout): PivotLayout {
  return {
    ...layout,
    rows: [...layout.columns, ...layout.rows.slice(MAX_COLUMN_DIMS)],
    columns: layout.rows.slice(0, MAX_COLUMN_DIMS),
  };
}

// ------------------------------------------------------------------ rows
export type SortMode = { by: 'label' } | { by: 'measure'; measure: Measure; descending: boolean };

export interface RowNode {
  label: string;
  path: string[];
  depth: number; // 1-based level of the row dimension
  children: RowNode[];
}

export function buildRowTree(tuples: string[][], R: number, sort: SortMode, index: PivotCellIndex): RowNode[] {
  const root: RowNode = { label: '', path: [], depth: 0, children: [] };
  for (const t of tuples) {
    let node = root;
    for (let d = 0; d < R; d++) {
      const label = t[d];
      let child = node.children.find((c) => c.label === label);
      if (!child) {
        child = { label, path: t.slice(0, d + 1), depth: d + 1, children: [] };
        node.children.push(child);
      }
      node = child;
    }
  }
  const byLabel = (a: RowNode, b: RowNode) => a.label.localeCompare(b.label, 'en', { numeric: true });
  const sortRec = (n: RowNode) => {
    n.children.sort((a, b) => {
      if (sort.by === 'measure') {
        const va = index.get(a.depth, a.path, 0, [], sort.measure);
        const vb = index.get(b.depth, b.path, 0, [], sort.measure);
        const na = va === null ? null : Number(va);
        const nb = vb === null ? null : Number(vb);
        if (na !== nb) {
          if (na === null) return 1;
          if (nb === null) return -1;
          return sort.descending ? nb - na : na - nb;
        }
      }
      return byLabel(a, b);
    });
    n.children.forEach(sortRec);
  };
  sortRec(root);
  return root.children;
}

/**
 * One visible row of the grid.
 * - kind 'member': a member row. In outline layout parent members carry their subtotal values.
 * - kind 'total': (tabular layout, or totals at the bottom) the subtotal of `path`.
 * - kind 'grand': the grand total.
 */
export interface VisibleRow {
  kind: 'member' | 'total' | 'grand';
  path: string[];
  depth: number; // number of row dimensions this row is grouped by (0 = grand total)
  hasChildren: boolean;
  /** whether the row shows values (outline parents without subtotals show their label only) */
  hasValues: boolean;
}

export const pathKey = (path: string[]) => path.join(SEP);

export function visibleRows(
  nodes: RowNode[],
  R: number,
  collapsed: ReadonlySet<string>,
  display: DisplayOptions,
): VisibleRow[] {
  const out: VisibleRow[] = [];
  const tabular = display.rowLayout === 'tabular';
  const walk = (ns: RowNode[]) => {
    for (const n of ns) {
      const parent = n.children.length > 0;
      const open = parent && !collapsed.has(pathKey(n.path));
      if (!parent || !open) {
        // leaf, or a collapsed parent: one row with its own values
        out.push({ kind: 'member', path: n.path, depth: n.depth, hasChildren: parent, hasValues: true });
        continue;
      }
      if (tabular) {
        // children first, then (optionally) the subtotal row of this member
        walk(n.children);
        if (display.showSubtotals) out.push({ kind: 'total', path: n.path, depth: n.depth, hasChildren: true, hasValues: true });
        continue;
      }
      // outline: a header row for the parent; its subtotal on that row (top) or in a row below
      const onTop = display.showSubtotals && display.totalsPosition === 'top';
      out.push({ kind: 'member', path: n.path, depth: n.depth, hasChildren: true, hasValues: onTop });
      walk(n.children);
      if (display.showSubtotals && display.totalsPosition === 'bottom') {
        out.push({ kind: 'total', path: n.path, depth: n.depth, hasChildren: true, hasValues: true });
      }
    }
  };
  if (R > 0) walk(nodes);
  out.push({ kind: 'grand', path: [], depth: 0, hasChildren: false, hasValues: true });
  return out;
}

/**
 * Labels of the row-header columns in TABULAR layout: one column per row dimension.
 * With repeatMemberNames the parent names are repeated on every row; without, a name shows
 * only where it changes (like SAC's default). Subtotal rows read "<member> Total".
 */
export function tabularLabels(rows: VisibleRow[], R: number, repeat: boolean): string[][] {
  const out: string[][] = [];
  let previous: string[] = [];
  for (const r of rows) {
    const cells = Array.from({ length: R }, () => '');
    if (r.kind === 'grand') {
      cells[0] = 'Grand total';
      out.push(cells);
      previous = [];
      continue;
    }
    const last = r.kind === 'total' ? r.depth - 1 : r.path.length - 1;
    for (let d = 0; d <= last; d++) {
      const label = r.kind === 'total' && d === last ? `${r.path[d]} Total` : r.path[d];
      const samePrefix = previous.length > d && pathKey(previous.slice(0, d + 1)) === pathKey(r.path.slice(0, d + 1));
      cells[d] = repeat || !samePrefix || d === last ? label : '';
    }
    out.push(cells);
    // after a subtotal row its own path is the context: siblings below keep the parents hidden
    previous = r.path;
  }
  return out;
}

// ------------------------------------------------------------------ columns
export interface DisplayCol {
  path: string[];
  depth: number; // == columns.length for leaves, < for subtotals, 0 = grand total
}

export function buildDisplayCols(colTuples: string[][], C: number, showSubtotals: boolean): DisplayCol[] {
  if (C === 0) return [{ path: [], depth: 0 }];
  const out: DisplayCol[] = [];
  for (let k = 0; k < colTuples.length; k++) {
    const t = colTuples[k];
    out.push({ path: t, depth: C });
    if (!showSubtotals) continue;
    const next = colTuples[k + 1];
    for (let d = C - 1; d >= 1; d--) {
      const prefixEnds = !next || pathKey(next.slice(0, d)) !== pathKey(t.slice(0, d));
      if (prefixEnds) out.push({ path: t.slice(0, d), depth: d });
    }
  }
  out.push({ path: [], depth: 0 });
  return out;
}

export function colLabel(c: DisplayCol, C: number): string {
  if (c.depth === 0) return 'Grand total';
  if (c.depth < C) return `${c.path.join(' › ')} Total`;
  return c.path.join(' › ');
}

// ------------------------------------------------------------------ model
export const MAX_VISIBLE_ROWS = 3000;
export const MAX_VISIBLE_COLUMNS = 80;

export interface PivotModel {
  tree: RowNode[];
  rows: VisibleRow[];
  cols: DisplayCol[];
  colsTruncated: boolean;
}

export function buildModel(
  layout: PivotLayout,
  rowTuples: string[][],
  colTuples: string[][],
  index: PivotCellIndex,
  collapsed: ReadonlySet<string>,
  sort: SortMode,
  display: DisplayOptions,
): PivotModel {
  const tree = buildRowTree(rowTuples, layout.rows.length, sort, index);
  const allCols = buildDisplayCols(colTuples, layout.columns.length, display.showSubtotals);
  return {
    tree,
    rows: visibleRows(tree, layout.rows.length, collapsed, display),
    cols: allCols.slice(0, MAX_VISIBLE_COLUMNS),
    colsTruncated: allCols.length > MAX_VISIBLE_COLUMNS,
  };
}

/** Every collapsible parent of the tree (for "collapse all"). */
export function parentKeys(tree: RowNode[], maxDepth = Infinity): Set<string> {
  const keys = new Set<string>();
  const walk = (ns: RowNode[]) =>
    ns.forEach((n) => {
      if (n.children.length && n.depth <= maxDepth) {
        keys.add(pathKey(n.path));
        walk(n.children);
      }
    });
  walk(tree);
  return keys;
}

// ------------------------------------------------------------------ export grid
export interface ExportGrid {
  /** header rows (strings); the last header row names the measures */
  header: string[][];
  /** body rows: labels for each row dimension, then raw numbers (null = empty).
   * `outlineLevel` nests a row under its subtotal for Excel row grouping (0 = top). */
  body: { labels: string[]; values: (number | null)[]; kind: VisibleRow['kind']; depth: number; outlineLevel: number }[];
  rowDimCount: number;
  measures: Measure[];
}

/**
 * The FULL pivot as a matrix, independent of what is expanded on screen: every level of every
 * row hierarchy, and every column (the screen shows at most MAX_VISIBLE_COLUMNS). Always tabular
 * (one column per row dimension) so it filters and pivots cleanly in Excel; repeat member names
 * and subtotals follow the view settings. Values are raw (unscaled) numbers.
 */
export function exportGrid(
  layout: PivotLayout,
  tree: RowNode[],
  colTuples: string[][],
  index: PivotCellIndex,
  display: DisplayOptions,
): ExportGrid {
  const R = Math.max(layout.rows.length, 1);
  const C = layout.columns.length;
  const rows = visibleRows(tree, layout.rows.length, new Set(), { ...display, rowLayout: 'tabular' });
  const labels = tabularLabels(rows, R, display.repeatMemberNames);
  const cols = buildDisplayCols(colTuples, C, display.showSubtotals);

  const dimHeader = layout.rows.length ? [...layout.rows] : [''];
  const header: string[][] = [];
  for (let h = 0; h < C; h++) {
    header.push([
      ...dimHeader.map(() => ''),
      ...cols.flatMap((c) => layout.measures.map(() => (c.depth > h ? c.path[h] : c.depth === h ? colLabel(c, C) : ''))),
    ]);
  }
  header.push([...dimHeader, ...cols.flatMap(() => layout.measures.map((m) => m))]);

  const body = rows.map((r, i) => ({
    labels: labels[i],
    kind: r.kind,
    depth: r.depth,
    // tabular order is children first, then "<member> Total": a leaf at depth d sits d-1 levels
    // deep, a subtotal of a depth-k member k-1 levels deep (summary row below its group)
    // without subtotal rows there is no summary row to fold into, so no grouping
    outlineLevel: !display.showSubtotals || r.kind === 'grand' ? 0 : Math.max(r.depth - 1, 0),
    values: cols.flatMap((c) =>
      layout.measures.map((m) => {
        const raw = index.get(r.depth, r.path, c.depth, c.path, m);
        return raw === null || raw === '' ? null : Number(raw);
      }),
    ),
  }));
  return { header, body, rowDimCount: dimHeader.length, measures: layout.measures };
}

export function toCsv(grid: ExportGrid): string {
  const esc = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const lines = grid.header.map((h) => h.map(esc).join(','));
  for (const r of grid.body) {
    lines.push([...r.labels, ...r.values.map((v) => (v === null ? '' : String(v)))].map(esc).join(','));
  }
  return lines.join('\n');
}

/** Excel number format per measure (values are exported unscaled). */
export function excelFormat(m: Measure): string {
  const kind = measureDef(m).kind;
  if (kind === 'percent') return '0.0%';
  if (kind === 'count' || kind === 'number') return '#,##0';
  return '#,##0;[Red]-#,##0';
}

/** Collapse state that shows the tree down to `level` (1 = top level only): every parent at
 * depth >= level is collapsed. */
export function collapseToLevel(tree: RowNode[], level: number): Set<string> {
  const keys = new Set<string>();
  const walk = (ns: RowNode[]) =>
    ns.forEach((n) => {
      if (n.children.length) {
        if (n.depth >= level) keys.add(pathKey(n.path));
        walk(n.children);
      }
    });
  walk(tree);
  return keys;
}
