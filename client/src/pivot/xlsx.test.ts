import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@databricks/appkit-ui/react', () => ({}));

import { headerMerges, workbookSheet } from './exportExcel';
import { columnName, crc32, xlsxBytes, xlsxFiles, zipStored } from './xlsx';
import type { ExportGrid } from './model';

const grid: ExportGrid = {
  header: [
    ['', '2025', '2025', '2025', '2025', 'Grand total', 'Grand total'],
    ['Statement Line', 'Amount EUR', 'Margin %', 'Amount EUR', 'Margin %', 'Amount EUR', 'Margin %'],
  ],
  body: [
    { labels: ['1 Revenue <A&B>'], values: [69380000.5, 1, 1, 1, 1, 1], kind: 'member', depth: 1, outlineLevel: 1 },
    { labels: ['2 Operating expenses'], values: [-42970000, null, 1, 1, 1, 1], kind: 'member', depth: 1, outlineLevel: 1 },
    { labels: ['Grand total'], values: [26410000.5, 0.3807, 1, 1, 1, 1], kind: 'grand', depth: 0, outlineLevel: 0 },
  ],
  rowDimCount: 1,
  measures: ['Amount EUR', 'Margin %'],
};
const ctx = { viewName: 'P&L FY2026', layout: { rows: [], columns: [], measures: [], filters: [] }, user: 'x@y.z', source: 'c.s.mv' };

describe('xlsx writer', () => {
  it('names columns like Excel', () => {
    expect([0, 25, 26, 27, 701, 702].map(columnName)).toEqual(['A', 'Z', 'AA', 'AB', 'ZZ', 'AAA']);
  });

  it('computes the standard CRC-32', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  });

  it('merges column headers within their parent only', () => {
    const g: ExportGrid = {
      ...grid,
      header: [
        ['', '2025', '2025', '2025', '2026', '2026', 'Grand total'],
        ['', 'Q1', 'Q1', '2025 Total', 'Q1', 'Q1', ''],
        ['Line', 'A', 'B', 'A', 'A', 'B', 'A'],
      ],
    };
    // row 0: 2025 over 3 columns, 2026 over 2; row 1: Q1 of 2025 and Q1 of 2026 stay separate
    expect(headerMerges(g, 3)).toEqual([
      { r1: 3, c1: 1, r2: 3, c2: 3 },
      { r1: 3, c1: 4, r2: 3, c2: 5 },
      { r1: 4, c1: 1, r2: 4, c2: 2 },
      { r1: 4, c1: 4, r2: 4, c2: 5 },
    ]);
  });

  it('writes numbers, formats, escaping, bold totals, grouping, filter and merges', () => {
    const files = xlsxFiles(workbookSheet(grid, ctx, new Date(2026, 11, 15)));
    const sheet = files['xl/worksheets/sheet1.xml'];
    expect(sheet).toContain('<v>69380000.5</v>');
    expect(sheet).toContain('1 Revenue &lt;A&amp;B&gt;');
    expect(sheet).toContain('state="frozen"');
    expect(sheet).toContain('<row r="6" outlineLevel="1">');
    expect(sheet).toContain('<outlinePr summaryBelow="1" summaryRight="1"/>');
    expect(sheet).toContain('<autoFilter ref="A5:G8"/>');
    expect(sheet).toContain('<mergeCell ref="B4:E4"/>');
    expect(files['xl/workbook.xml']).toContain('_xlnm._FilterDatabase');
    expect(files['xl/styles.xml']).toContain('formatCode="#,##0;[Red]-#,##0"');
    expect(files['xl/styles.xml']).toContain('style="double"');
  });

  it('compresses the package (deflate) and writes a file for an external check', async () => {
    const sheet = workbookSheet(grid, ctx);
    const deflated = await xlsxBytes(sheet);
    const stored = zipStored(xlsxFiles(sheet));
    expect([...deflated.slice(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]);
    expect(new DataView(deflated.buffer).getUint16(8, true)).toBe(8); // method 8 = deflate
    expect(deflated.length).toBeLessThan(stored.length);
    writeFileSync(join(tmpdir(), 'financial-analyzer-test.xlsx'), deflated);
  });
});
