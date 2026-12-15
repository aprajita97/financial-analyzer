// A minimal .xlsx writer with no dependencies: one worksheet, inline strings, numbers with a
// number format, bold / italic / grey text, a header fill, borders, column widths, frozen panes,
// row grouping (outline), an auto-filter, merged cells, and deflate compression (the browser's
// built-in CompressionStream; stored entries where it is not available).
//
// Why not a library: the common ones pull in `archiver`/`zip-stream`, which the Databricks Apps
// npm mirror does not serve, so the app build fails. An .xlsx file is a ZIP of a few XML files;
// this writes them into a standard ZIP.

export type CellStyle = {
  bold?: boolean;
  italic?: boolean;
  grey?: boolean;
  size?: number;
  /** header look: light grey fill + thin bottom border */
  header?: boolean;
  /** grand-total look: thin top border + double bottom border */
  grandTotal?: boolean;
  /** Excel number format code, e.g. '#,##0' or '0.0%' */
  numFmt?: string;
  align?: 'left' | 'center' | 'right';
};

export type XlsxCell = { value: string | number | null; style?: CellStyle } | null;

/** A cell range, 0-based and inclusive. */
export interface XlsxRange {
  r1: number;
  c1: number;
  r2: number;
  c2: number;
}

export interface XlsxSheet {
  name: string;
  rows: XlsxCell[][];
  columnWidths?: number[];
  frozenRows?: number;
  frozenColumns?: number;
  /** outline (grouping) level per row, 0..7; summary rows sit BELOW their group */
  rowOutlineLevels?: number[];
  /** filter dropdowns: the first row of the range is the header row */
  autoFilter?: XlsxRange;
  merges?: XlsxRange[];
}

const ref = (r: number, c: number) => `${columnName(c)}${r + 1}`;
const rangeRef = (g: XlsxRange) => `${ref(g.r1, g.c1)}:${ref(g.r2, g.c2)}`;
const absRef = (g: XlsxRange) => `$${columnName(g.c1)}$${g.r1 + 1}:$${columnName(g.c2)}$${g.r2 + 1}`;

// ------------------------------------------------------------------ XML helpers
const esc = (s: string) =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    // characters XML 1.0 does not allow
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');

/** 0 -> A, 25 -> Z, 26 -> AA */
export function columnName(index: number): string {
  let n = index + 1;
  let name = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    name = String.fromCharCode(65 + r) + name;
    n = Math.floor((n - 1) / 26);
  }
  return name;
}

// ------------------------------------------------------------------ styles
const BUILTIN_FORMATS: Record<string, number> = { General: 0, '0': 1, '0.00': 2, '#,##0': 3, '#,##0.00': 4, '0%': 9, '0.00%': 10 };

class StyleTable {
  private fonts = ['<font><sz val="11"/><name val="Calibri"/></font>'];
  private fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'];
  private borders = ['<border><left/><right/><top/><bottom/><diagonal/></border>'];
  private numFmts: string[] = [];
  private xfs = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'];
  private index = new Map<string, number>([['{}', 0]]);

  private add(list: string[], xml: string): number {
    const at = list.indexOf(xml);
    if (at >= 0) return at;
    list.push(xml);
    return list.length - 1;
  }

  id(style: CellStyle | undefined): number {
    if (!style) return 0;
    const key = JSON.stringify(style);
    const known = this.index.get(key);
    if (known !== undefined) return known;

    const font = this.add(
      this.fonts,
      `<font>${style.bold ? '<b/>' : ''}${style.italic ? '<i/>' : ''}<sz val="${style.size ?? 11}"/>${
        style.grey ? '<color rgb="FF666666"/>' : ''
      }<name val="Calibri"/></font>`,
    );
    const fill = style.header
      ? this.add(this.fills, '<fill><patternFill patternType="solid"><fgColor rgb="FFEFEFEF"/><bgColor indexed="64"/></patternFill></fill>')
      : 0;
    const border = style.header
      ? this.add(this.borders, '<border><left/><right/><top/><bottom style="thin"><color rgb="FFBFBFBF"/></bottom><diagonal/></border>')
      : style.grandTotal
        ? this.add(this.borders, '<border><left/><right/><top style="thin"/><bottom style="double"/><diagonal/></border>')
        : 0;
    let numFmt = 0;
    if (style.numFmt) {
      numFmt = BUILTIN_FORMATS[style.numFmt] ?? 164 + this.add(this.numFmts, style.numFmt);
    }
    const align = style.align ? `<alignment horizontal="${style.align}"/>` : '';
    const xf = `<xf numFmtId="${numFmt}" fontId="${font}" fillId="${fill}" borderId="${border}" xfId="0"${
      numFmt ? ' applyNumberFormat="1"' : ''
    }${font ? ' applyFont="1"' : ''}${fill ? ' applyFill="1"' : ''}${border ? ' applyBorder="1"' : ''}${align ? ' applyAlignment="1"' : ''}>${align}</xf>`;
    this.xfs.push(xf);
    const id = this.xfs.length - 1;
    this.index.set(key, id);
    return id;
  }

  xml(): string {
    const fmts = this.numFmts.length
      ? `<numFmts count="${this.numFmts.length}">${this.numFmts.map((f, i) => `<numFmt numFmtId="${164 + i}" formatCode="${esc(f)}"/>`).join('')}</numFmts>`
      : '';
    return (
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      fmts +
      `<fonts count="${this.fonts.length}">${this.fonts.join('')}</fonts>` +
      `<fills count="${this.fills.length}">${this.fills.join('')}</fills>` +
      `<borders count="${this.borders.length}">${this.borders.join('')}</borders>` +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      `<cellXfs count="${this.xfs.length}">${this.xfs.join('')}</cellXfs>` +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
      '</styleSheet>'
    );
  }
}

// ------------------------------------------------------------------ worksheet
function sheetXml(sheet: XlsxSheet, styles: StyleTable): string {
  const fr = sheet.frozenRows ?? 0;
  const fc = sheet.frozenColumns ?? 0;
  const pane =
    fr || fc
      ? `<pane${fc ? ` xSplit="${fc}"` : ''}${fr ? ` ySplit="${fr}"` : ''} topLeftCell="${columnName(fc)}${fr + 1}" activePane="${
          fr && fc ? 'bottomRight' : fr ? 'bottomLeft' : 'topRight'
        }" state="frozen"/>`
      : '';
  const cols = sheet.columnWidths?.length
    ? `<cols>${sheet.columnWidths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>`
    : '';
  const levels = sheet.rowOutlineLevels ?? [];
  const maxLevel = Math.min(7, Math.max(0, ...levels));
  const rows = sheet.rows
    .map((row, r) => {
      const cells = row
        .map((cell, c) => {
          if (!cell) return '';
          const cellRef = ref(r, c);
          const s = styles.id(cell.style);
          const sAttr = s ? ` s="${s}"` : '';
          if (cell.value === null || cell.value === '') return s ? `<c r="${cellRef}"${sAttr}/>` : '';
          if (typeof cell.value === 'number') {
            return Number.isFinite(cell.value) ? `<c r="${cellRef}"${sAttr}><v>${cell.value}</v></c>` : `<c r="${cellRef}"${sAttr}/>`;
          }
          return `<c r="${cellRef}"${sAttr} t="inlineStr"><is><t xml:space="preserve">${esc(cell.value)}</t></is></c>`;
        })
        .join('');
      const level = Math.min(7, Math.max(0, levels[r] ?? 0));
      return `<row r="${r + 1}"${level ? ` outlineLevel="${level}"` : ''}>${cells}</row>`;
    })
    .join('');
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    // element order is fixed by the spec: sheetPr, sheetViews, sheetFormatPr, cols, sheetData, autoFilter, mergeCells
    (maxLevel ? '<sheetPr><outlinePr summaryBelow="1" summaryRight="1"/></sheetPr>' : '') +
    `<sheetViews><sheetView workbookViewId="0">${pane}</sheetView></sheetViews>` +
    `<sheetFormatPr defaultRowHeight="15"${maxLevel ? ` outlineLevelRow="${maxLevel}"` : ''}/>` +
    cols +
    `<sheetData>${rows}</sheetData>` +
    (sheet.autoFilter ? `<autoFilter ref="${rangeRef(sheet.autoFilter)}"/>` : '') +
    (sheet.merges?.length ? `<mergeCells count="${sheet.merges.length}">${sheet.merges.map((g) => `<mergeCell ref="${rangeRef(g)}"/>`).join('')}</mergeCells>` : '') +
    '</worksheet>'
  );
}

/** The files of an .xlsx package (path -> XML text). Exported for tests. */
export function xlsxFiles(sheet: XlsxSheet): Record<string, string> {
  const styles = new StyleTable();
  const worksheet = sheetXml(sheet, styles); // fills the style table, so it runs before styles.xml()
  const name = esc(sheet.name.slice(0, 31).replace(/[[\]:*?/\\]/g, ' '));
  return {
    '[Content_Types].xml':
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      '</Types>',
    '_rels/.rels':
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '</Relationships>',
    'xl/workbook.xml':
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      `<sheets><sheet name="${name}" sheetId="1" r:id="rId1"/></sheets>` +
      (sheet.autoFilter
        ? `<definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">'${name.replace(/'/g, "''")}'!${absRef(sheet.autoFilter)}</definedName></definedNames>`
        : '') +
      '</workbook>',
    'xl/_rels/workbook.xml.rels':
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
      '</Relationships>',
    'xl/styles.xml': styles.xml(),
    'xl/worksheets/sheet1.xml': worksheet,
  };
}

// ------------------------------------------------------------------ ZIP (stored entries)
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

interface ZipEntry {
  name: Uint8Array;
  crc: number;
  size: number; // uncompressed
  method: 0 | 8; // 0 = stored, 8 = deflate
  data: Uint8Array; // as written (compressed for method 8)
}

function zipArchive(entries: ZipEntry[]): Uint8Array<ArrayBuffer> {
  const now = new Date();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | Math.floor(now.getSeconds() / 2);
  const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const e of entries) {
    const local = new Uint8Array(30 + e.name.length + e.data.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); // UTF-8 names
    lv.setUint16(8, e.method, true);
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, e.crc, true);
    lv.setUint32(18, e.data.length, true);
    lv.setUint32(22, e.size, true);
    lv.setUint16(26, e.name.length, true);
    lv.setUint16(28, 0, true);
    local.set(e.name, 30);
    local.set(e.data, 30 + e.name.length);
    locals.push(local);

    const central = new Uint8Array(46 + e.name.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, e.method, true);
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, e.crc, true);
    cv.setUint32(20, e.data.length, true);
    cv.setUint32(24, e.size, true);
    cv.setUint16(28, e.name.length, true);
    cv.setUint32(42, offset, true);
    central.set(e.name, 46);
    centrals.push(central);
    offset += local.length;
  }
  const centralSize = centrals.reduce((n, c) => n + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  const out = new Uint8Array(new ArrayBuffer(offset + centralSize + end.length));
  let at = 0;
  for (const part of [...locals, ...centrals, end]) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

const encode = (content: string | Uint8Array) => (typeof content === 'string' ? new TextEncoder().encode(content) : content);

/** A ZIP archive with stored (uncompressed) entries and UTF-8 names. */
export function zipStored(files: Record<string, string | Uint8Array>): Uint8Array<ArrayBuffer> {
  return zipArchive(
    Object.entries(files).map(([path, content]) => {
      const data = encode(content);
      return { name: encode(path), crc: crc32(data), size: data.length, method: 0, data };
    }),
  );
}

async function deflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** A ZIP archive with deflate-compressed entries (browser CompressionStream); stored entries
 * where CompressionStream is not available. */
export async function zipDeflated(files: Record<string, string | Uint8Array>): Promise<Uint8Array<ArrayBuffer>> {
  if (typeof CompressionStream === 'undefined') return zipStored(files);
  const entries: ZipEntry[] = [];
  for (const [path, content] of Object.entries(files)) {
    const data = encode(content);
    const packed = await deflateRaw(data);
    entries.push({ name: encode(path), crc: crc32(data), size: data.length, method: 8, data: packed });
  }
  return zipArchive(entries);
}

export function xlsxBytes(sheet: XlsxSheet): Promise<Uint8Array<ArrayBuffer>> {
  return zipDeflated(xlsxFiles(sheet));
}
