// The field list of the Analyzer: which metric-view dimensions and measures users can drag, how
// they are grouped, which dimensions form a hierarchy, and how measures are formatted.
//
// THIS IS THE FILE TO EDIT WHEN YOU POINT THE APP AT YOUR OWN METRIC VIEW (see README.md):
// the names must match the dimension/measure names of the view registered under METRIC_KEY in
// config/metric-views/definitions.json. `npm run typegen` checks them against the live view.
import type { InferDimensionKeys, InferMeasureKeys } from '@databricks/appkit-ui/react';

export const METRIC_KEY = 'actuals' as const;

export type Dim = InferDimensionKeys<typeof METRIC_KEY>;
export type Measure = InferMeasureKeys<typeof METRIC_KEY>;

export interface DimDef {
  key: Dim;
  group: string;
}

export interface MeasureDef {
  key: Measure;
  kind: 'currency' | 'percent' | 'number' | 'count';
  /** Colour the value by sign (positive = good). */
  signed?: boolean;
  /** Not scaled to k / m (e.g. a local-currency amount or a rate). */
  unscaled?: boolean;
  description: string;
}

/** A hierarchy is an ordered list of dimensions, top level first. Dragging the hierarchy onto
 * Rows or Columns places all of its levels; each level can still be removed on its own. */
export interface HierarchyDef {
  id: string;
  name: string;
  levels: Dim[];
}

export const DIMENSIONS: DimDef[] = [
  { key: 'Fiscal Year', group: 'Time' },
  { key: 'Quarter', group: 'Time' },
  { key: 'Period', group: 'Time' },
  { key: 'Statement Line', group: 'Account' },
  { key: 'Account Group', group: 'Account' },
  { key: 'GL Account', group: 'Account' },
  { key: 'Region', group: 'Entity' },
  { key: 'Country', group: 'Entity' },
  { key: 'Legal Entity', group: 'Entity' },
  { key: 'Business Line', group: 'Cost centre' },
  { key: 'Cost Centre', group: 'Cost centre' },
  { key: 'Local Currency', group: 'Other' },
];

export const HIERARCHIES: HierarchyDef[] = [
  { id: 'h_account', name: 'Account hierarchy', levels: ['Statement Line', 'Account Group', 'GL Account'] },
  { id: 'h_entity', name: 'Entity hierarchy', levels: ['Region', 'Country', 'Legal Entity'] },
  { id: 'h_cost_centre', name: 'Cost centre hierarchy', levels: ['Business Line', 'Cost Centre'] },
  { id: 'h_time', name: 'Time hierarchy', levels: ['Fiscal Year', 'Quarter', 'Period'] },
];

export const MEASURES: MeasureDef[] = [
  { key: 'Amount EUR', kind: 'currency', signed: true, description: 'Posted amount in group currency (revenue +, costs −)' },
  { key: 'Revenue EUR', kind: 'currency', description: 'Amount on revenue accounts' },
  { key: 'Costs EUR', kind: 'currency', description: 'Amount on cost accounts (negative)' },
  { key: 'Margin %', kind: 'percent', signed: true, description: 'Result / revenue, exact on every subtotal' },
  {
    key: 'Amount Local Currency',
    kind: 'currency',
    unscaled: true,
    description: 'Amount in the entity currency — only meaningful with Local Currency on rows/columns or filtered',
  },
  { key: 'Journal Lines', kind: 'count', description: 'Number of posted lines' },
];

/** "Data through …" line under the toolbar: latest member of this dimension that has data. */
export const FRESHNESS: { dimension: Dim; measure: Measure } = { dimension: 'Period', measure: 'Journal Lines' };

/** Used as the CSV/Excel file name and in the header. */
export const APP_TITLE = 'Financial Analyzer';
export const CURRENCY_SYMBOL = '€';
export const CURRENCY_CODE = 'EUR';

const DIM_KEYS = new Set<string>(DIMENSIONS.map((d) => d.key));
const MEASURE_KEYS = new Set<string>(MEASURES.map((m) => m.key));
const HIERARCHY_IDS = new Map<string, HierarchyDef>(HIERARCHIES.map((h) => [h.id, h]));

export function isDim(x: string): x is Dim {
  return DIM_KEYS.has(x);
}
export function isMeasure(x: string): x is Measure {
  return MEASURE_KEYS.has(x);
}
export function hierarchyById(id: string): HierarchyDef | undefined {
  return HIERARCHY_IDS.get(id);
}
export function measureDef(m: Measure): MeasureDef {
  return MEASURES.find((d) => d.key === m) ?? MEASURES[0];
}
/** The hierarchy a dimension belongs to, if any. */
export function hierarchyOf(d: Dim): HierarchyDef | undefined {
  return HIERARCHIES.find((h) => h.levels.includes(d));
}

export interface PivotFilter {
  member: Dim;
  values: string[];
}

export interface PivotLayout {
  rows: Dim[];
  columns: Dim[];
  measures: Measure[];
  filters: PivotFilter[];
}

export const MAX_ROW_DIMS = 6;
export const MAX_COLUMN_DIMS = 3;
export const MAX_MEASURES = 8;

export const DEFAULT_LAYOUT: PivotLayout = {
  rows: ['Statement Line', 'Account Group', 'GL Account'],
  columns: ['Quarter'],
  measures: ['Amount EUR'],
  filters: [{ member: 'Fiscal Year', values: ['2026'] }],
};

export type Scale = 'units' | 'thousands' | 'millions';

/** Display options (SAC "table properties"): outline vs tabular rows, repeat member names, totals. */
export interface DisplayOptions {
  /** outline = one indented row header column (tree); tabular = one column per row dimension */
  rowLayout: 'outline' | 'tabular';
  /** tabular only: repeat the parent member name on every row instead of showing it once */
  repeatMemberNames: boolean;
  /** show subtotal rows and subtotal columns (the grand total always shows) */
  showSubtotals: boolean;
  /** subtotal rows above (outline, like SAC) or below their children */
  totalsPosition: 'top' | 'bottom';
}

export const DEFAULT_DISPLAY: DisplayOptions = {
  rowLayout: 'outline',
  repeatMemberNames: false,
  showSubtotals: true,
  totalsPosition: 'top',
};

export function formatValue(raw: string | null | undefined, m: Measure, scale: Scale): string {
  if (raw === null || raw === undefined || raw === '') return '';
  const n = Number(raw);
  if (!Number.isFinite(n)) return '';
  const def = measureDef(m);
  if (def.kind === 'percent') {
    return `${(n * 100).toLocaleString('en-GB', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
  }
  if (def.kind === 'count' || def.kind === 'number') return Math.round(n).toLocaleString('en-GB');
  if (def.unscaled) return Math.round(n).toLocaleString('en-GB');
  const div = scale === 'millions' ? 1e6 : scale === 'thousands' ? 1e3 : 1;
  const digits = scale === 'millions' ? 2 : scale === 'thousands' ? 1 : 0;
  return (n / div).toLocaleString('en-GB', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function scaleSuffix(scale: Scale): string {
  return scale === 'millions' ? `${CURRENCY_CODE} m` : scale === 'thousands' ? `${CURRENCY_CODE} k` : CURRENCY_CODE;
}

export function signClass(raw: string | null | undefined, m: Measure): string {
  if (!measureDef(m).signed || raw === null || raw === undefined) return '';
  const n = Number(raw);
  if (!Number.isFinite(n) || n === 0) return '';
  return n > 0 ? 'text-success' : 'text-destructive';
}

/** A cell value from the warehouse as text (JSON_ARRAY results are strings, numbers or null). */
export function cellText(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'bigint') return String(v);
  return JSON.stringify(v);
}
