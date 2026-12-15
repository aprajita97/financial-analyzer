// Excel (.xlsx) export of the visible pivot, written by the dependency-free writer in xlsx.ts.
import { APP_TITLE, CURRENCY_CODE, type PivotLayout } from './fields';
import { excelFormat, type ExportGrid } from './model';
import { xlsxBytes, type XlsxCell, type XlsxRange, type XlsxSheet } from './xlsx';

export interface ExportContext {
  viewName: string | null;
  layout: PivotLayout;
  user: string | null;
  source: string | null;
}

function fileBase(ctx: ExportContext): string {
  const stamp = new Date().toISOString().slice(0, 10);
  return `${(ctx.viewName ?? APP_TITLE).replace(/[^\w-]+/g, '_')}_${stamp}`;
}

export function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/** The worksheet rows for a pivot export (exported for tests). */
export function workbookRows(grid: ExportGrid, ctx: ExportContext, exportedAt = new Date()): XlsxCell[][] {
  const filters = ctx.layout.filters
    .filter((f) => f.values.length > 0)
    .map((f) => `${f.member}: ${f.values.join(', ')}`)
    .join(' · ');
  const title: XlsxCell[][] = [
    [{ value: ctx.viewName ?? APP_TITLE, style: { bold: true, size: 13 } }],
    [{ value: `Filters: ${filters || 'none'} · Amounts in ${CURRENCY_CODE} (unscaled)`, style: { italic: true, grey: true } }],
    [
      {
        value: `Exported ${exportedAt.toLocaleString('en-GB')}${ctx.user ? ` by ${ctx.user}` : ''}${ctx.source ? ` · Source: ${ctx.source}` : ''}`,
        style: { italic: true, grey: true },
      },
    ],
  ];
  const header = grid.header.map((h) =>
    h.map((text, i): XlsxCell => ({ value: text, style: { bold: true, header: true, align: i < grid.rowDimCount ? 'left' : 'center' } })),
  );
  const formats = (grid.body[0]?.values ?? []).map((_, i) => excelFormat(grid.measures[i % grid.measures.length]));
  const body = grid.body.map((r) => {
    const bold = r.kind !== 'member';
    const grandTotal = r.kind === 'grand';
    return [
      ...r.labels.map((text): XlsxCell => ({ value: text, style: { bold, grandTotal } })),
      ...r.values.map((v, i): XlsxCell => ({ value: v, style: { bold, grandTotal, numFmt: formats[i] } })),
    ];
  });
  return [...title, ...header, ...body];
}

const TITLE_ROWS = 3;

/** Merge identical neighbouring column-header labels (e.g. "Q1" across its measures, "2025"
 * across its quarters). A run only continues while every header row ABOVE is identical too, so
 * "Q1" of 2025 never merges with "Q1" of 2026. */
export function headerMerges(grid: ExportGrid, firstRow: number): XlsxRange[] {
  const merges: XlsxRange[] = [];
  const last = grid.header.length - 1; // the measure-name row is not merged
  for (let h = 0; h < last; h++) {
    const row = grid.header[h];
    let c = grid.rowDimCount;
    while (c < row.length) {
      let end = c;
      const same = (a: number, b: number) => grid.header.slice(0, h + 1).every((r) => r[a] === r[b]);
      while (row[c] !== '' && end + 1 < row.length && same(c, end + 1)) end++;
      if (end > c) merges.push({ r1: firstRow + h, c1: c, r2: firstRow + h, c2: end });
      c = end + 1;
    }
  }
  return merges;
}

/** The worksheet for a pivot export: title block, headers (merged), body with row grouping,
 * filter dropdowns on the last header row, frozen headers and label columns. */
export function workbookSheet(grid: ExportGrid, ctx: ExportContext, exportedAt = new Date()): XlsxSheet {
  const rows = workbookRows(grid, ctx, exportedAt);
  const width = grid.rowDimCount + (grid.body[0]?.values.length ?? grid.measures.length);
  const headerTop = TITLE_ROWS;
  const headerBottom = TITLE_ROWS + grid.header.length - 1;
  return {
    name: 'Pivot',
    rows,
    frozenRows: headerBottom + 1,
    frozenColumns: grid.rowDimCount,
    columnWidths: Array.from({ length: width }, (_, i) => (i < grid.rowDimCount ? 32 : 16)),
    rowOutlineLevels: [...Array.from({ length: headerBottom + 1 }, () => 0), ...grid.body.map((r) => r.outlineLevel)],
    autoFilter: grid.body.length ? { r1: headerBottom, c1: 0, r2: headerBottom + grid.body.length, c2: width - 1 } : undefined,
    merges: headerMerges(grid, headerTop),
  };
}

export async function exportXlsx(grid: ExportGrid, ctx: ExportContext): Promise<void> {
  const bytes = await xlsxBytes(workbookSheet(grid, ctx));
  download(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `${fileBase(ctx)}.xlsx`);
}

export function exportCsvFile(csv: string, ctx: ExportContext) {
  download(new Blob([`${String.fromCharCode(0xfeff)}${csv}`], { type: 'text/csv;charset=utf-8' }), `${fileBase(ctx)}.csv`);
}
