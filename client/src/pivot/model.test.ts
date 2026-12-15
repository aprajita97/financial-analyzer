import { describe, expect, it, vi } from 'vitest';

// fields.ts only imports types from appkit-ui; keep the test free of the React bundle.
vi.mock('@databricks/appkit-ui/react', () => ({}));

import { DEFAULT_DISPLAY, HIERARCHIES, type PivotLayout } from './fields';
import {
  buildDisplayCols,
  buildModel,
  collapseToLevel,
  exportGrid,
  moveField,
  pathKey,
  placeHierarchy,
  swapAxes,
  tabularLabels,
  toCsv,
  visibleRows,
} from './model';
import type { PivotCellIndex } from './usePivotData';

const account = HIERARCHIES.find((h) => h.id === 'h_account')!;
const entity = HIERARCHIES.find((h) => h.id === 'h_entity')!;

const base: PivotLayout = { rows: [], columns: [], measures: ['Amount EUR'], filters: [] };

// Two statement lines, revenue with two groups; values are the number of leaf accounts below.
const tuples = [
  ['1 Revenue', 'Fee income', '400100 Fund administration fees'],
  ['1 Revenue', 'Fee income', '400200 Depositary fees'],
  ['1 Revenue', 'Other income', '410100 Pass-through income'],
  ['2 Operating expenses', 'Personnel costs', '500100 Salaries and wages'],
];
const index: PivotCellIndex = {
  get: (i, rowPrefix) => {
    if (i === 0) return String(tuples.length);
    return String(tuples.filter((t) => pathKey(t.slice(0, i)) === pathKey(rowPrefix)).length);
  },
};
const layout3: PivotLayout = { ...base, rows: [...account.levels] };

describe('layout moves', () => {
  it('places all levels of a hierarchy in order, as one block', () => {
    const l = placeHierarchy({ ...base, rows: ['Fiscal Year'] }, account, 'rows');
    expect(l.rows).toEqual(['Fiscal Year', 'Statement Line', 'Account Group', 'GL Account']);
  });
  it('moves levels that were already placed elsewhere', () => {
    const l = placeHierarchy({ ...base, columns: ['Account Group'] }, account, 'rows');
    expect(l.columns).toEqual([]);
    expect(l.rows).toEqual(account.levels);
  });
  it('ignores a hierarchy that does not fit the zone', () => {
    const l = placeHierarchy({ ...base, columns: ['Fiscal Year'] }, entity, 'columns');
    expect(l.columns).toEqual(['Fiscal Year']); // 1 + 3 levels > 3 columns
  });
  it('keeps a dimension on one axis only and respects drop position', () => {
    let l = moveField(base, 'Region', 'rows');
    l = moveField(l, 'Fiscal Year', 'rows', 'Region');
    expect(l.rows).toEqual(['Fiscal Year', 'Region']);
    l = moveField(l, 'Region', 'columns');
    expect(l.rows).toEqual(['Fiscal Year']);
    expect(l.columns).toEqual(['Region']);
  });
  it('rejects a measure on rows and a dimension in measures', () => {
    expect(moveField(base, 'Amount EUR', 'rows')).toBe(base);
    expect(moveField(base, 'Region', 'measures')).toBe(base);
  });
  it('swaps rows and columns within the column limit', () => {
    const l = swapAxes({ ...base, rows: ['Region', 'Country', 'Legal Entity', 'Cost Centre'], columns: ['Quarter'] });
    expect(l.columns).toEqual(['Region', 'Country', 'Legal Entity']);
    expect(l.rows).toEqual(['Quarter', 'Cost Centre']);
  });
});

describe('rows', () => {
  const model = (display = DEFAULT_DISPLAY, collapsed = new Set<string>()) =>
    buildModel(layout3, tuples, [], index, collapsed, { by: 'label' }, display);

  it('outline: parents carry their subtotal on top, grand total last', () => {
    const rows = model().rows;
    expect(rows.map((r) => `${r.kind}:${r.path.at(-1) ?? ''}`)).toEqual([
      'member:1 Revenue',
      'member:Fee income',
      'member:400100 Fund administration fees',
      'member:400200 Depositary fees',
      'member:Other income',
      'member:410100 Pass-through income',
      'member:2 Operating expenses',
      'member:Personnel costs',
      'member:500100 Salaries and wages',
      'grand:',
    ]);
    expect(rows.every((r) => r.hasValues)).toBe(true);
  });

  it('outline with totals at the bottom: parent header without values, total row after children', () => {
    const rows = model({ ...DEFAULT_DISPLAY, totalsPosition: 'bottom' }).rows;
    expect(rows[0]).toMatchObject({ kind: 'member', hasValues: false });
    const revenueTotal = rows.findIndex((r) => r.kind === 'total' && pathKey(r.path) === pathKey(['1 Revenue']));
    expect(revenueTotal).toBe(rows.findIndex((r) => r.path.at(-1) === '2 Operating expenses') - 1);
  });

  it('subtotals off: no subtotal values anywhere, grand total stays', () => {
    const rows = model({ ...DEFAULT_DISPLAY, showSubtotals: false }).rows;
    expect(rows.filter((r) => r.kind === 'total')).toHaveLength(0);
    expect(rows.filter((r) => r.kind === 'member' && r.hasChildren).every((r) => !r.hasValues)).toBe(true);
    expect(rows.at(-1)?.kind).toBe('grand');
  });

  it('collapse to level 1 shows the statement lines with their values', () => {
    const m = model();
    const rows = model(DEFAULT_DISPLAY, collapseToLevel(m.tree, 1)).rows;
    expect(rows.map((r) => r.path.at(-1) ?? 'grand')).toEqual(['1 Revenue', '2 Operating expenses', 'grand']);
    expect(rows.every((r) => r.hasValues)).toBe(true);
  });

  it('tabular: children first, then "<member> Total"', () => {
    const rows = visibleRows(model().tree, 3, new Set(), { ...DEFAULT_DISPLAY, rowLayout: 'tabular' });
    const labels = tabularLabels(rows, 3, false);
    expect(labels.slice(0, 4)).toEqual([
      ['1 Revenue', 'Fee income', '400100 Fund administration fees'],
      ['', '', '400200 Depositary fees'],
      ['', 'Fee income Total', ''],
      ['', 'Other income', '410100 Pass-through income'],
    ]);
    expect(labels.at(-1)).toEqual(['Grand total', '', '']);
  });

  it('tabular with repeat member names: every row carries its parents', () => {
    const rows = visibleRows(model().tree, 3, new Set(), { ...DEFAULT_DISPLAY, rowLayout: 'tabular' });
    const labels = tabularLabels(rows, 3, true);
    expect(labels[1]).toEqual(['1 Revenue', 'Fee income', '400200 Depositary fees']);
    expect(labels[2]).toEqual(['1 Revenue', 'Fee income Total', '']);
  });
});

describe('columns', () => {
  const cols = [
    ['2025', 'Q1'],
    ['2025', 'Q2'],
    ['2026', 'Q1'],
  ];
  it('adds a subtotal after each closed prefix and a grand total', () => {
    expect(buildDisplayCols(cols, 2, true).map((c) => c.path.join('/') || 'GT')).toEqual([
      '2025/Q1',
      '2025/Q2',
      '2025',
      '2026/Q1',
      '2026',
      'GT',
    ]);
  });
  it('without subtotals keeps leaves and the grand total', () => {
    expect(buildDisplayCols(cols, 2, false).map((c) => c.path.join('/') || 'GT')).toEqual(['2025/Q1', '2025/Q2', '2026/Q1', 'GT']);
  });
});

describe('export', () => {
  const tree = buildModel(layout3, tuples, [], index, new Set(), { by: 'label' }, DEFAULT_DISPLAY).tree;

  it('is always tabular, honours repeat member names, and carries raw numbers', () => {
    const display = { ...DEFAULT_DISPLAY, repeatMemberNames: true };
    const grid = exportGrid(layout3, tree, [], index, display);
    expect(grid.header).toEqual([['Statement Line', 'Account Group', 'GL Account', 'Amount EUR']]);
    expect(grid.body[0]).toMatchObject({ labels: ['1 Revenue', 'Fee income', '400100 Fund administration fees'], values: [1] });
    expect(grid.body.at(-1)).toMatchObject({ kind: 'grand', values: [4] });
    const csv = toCsv(grid).split('\n');
    expect(csv[0]).toBe('Statement Line,Account Group,GL Account,Amount EUR');
    expect(csv.at(-1)).toBe('Grand total,,,4');
  });

  it('exports every level even when the screen is collapsed', () => {
    // the export does not take a collapse state at all: collapsing on screen changes nothing
    const grid = exportGrid(layout3, tree, [], index, DEFAULT_DISPLAY);
    const leaves = grid.body.filter((r) => r.kind === 'member').map((r) => r.labels[2]);
    expect(leaves).toEqual([
      '400100 Fund administration fees',
      '400200 Depositary fees',
      '410100 Pass-through income',
      '500100 Salaries and wages',
    ]);
    expect(grid.body.filter((r) => r.kind === 'total')).toHaveLength(5); // 3 groups + 2 statement lines
  });

  it('exports every column, beyond the on-screen column limit', () => {
    const many = Array.from({ length: 120 }, (_, i) => [`P${String(i).padStart(3, '0')}`]);
    const l = { ...layout3, columns: ['Period' as const] };
    const grid = exportGrid(l, tree, many, index, DEFAULT_DISPLAY);
    expect(grid.header[0].length).toBe(3 + 121); // 3 label columns + 120 periods + grand total
  });

  it('nests rows for Excel grouping: leaf 2, group total 1, statement-line total 0', () => {
    const grid = exportGrid(layout3, tree, [], index, DEFAULT_DISPLAY);
    const level = (label: string) => grid.body.find((r) => r.labels.includes(label))?.outlineLevel;
    expect(level('400100 Fund administration fees')).toBe(2);
    expect(level('Fee income Total')).toBe(1);
    expect(level('1 Revenue Total')).toBe(0);
    expect(grid.body.at(-1)?.outlineLevel).toBe(0);
  });

  it('does not group rows when subtotals are off (no summary row to fold into)', () => {
    const grid = exportGrid(layout3, tree, [], index, { ...DEFAULT_DISPLAY, showSubtotals: false });
    expect(grid.body.every((r) => r.outlineLevel === 0)).toBe(true);
  });
});
