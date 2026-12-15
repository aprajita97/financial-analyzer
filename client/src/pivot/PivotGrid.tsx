import { ChevronDown, ChevronRight } from 'lucide-react';
import { formatValue, signClass, type DisplayOptions, type PivotLayout, type Scale } from './fields';
import { pathKey, tabularLabels, type PivotModel, type VisibleRow, MAX_VISIBLE_ROWS } from './model';
import type { PivotCellIndex } from './usePivotData';

const TH = 'border-b border-r whitespace-nowrap';

function rowClass(r: VisibleRow, R: number): string {
  if (r.kind === 'grand') return 'font-semibold bg-secondary';
  if (r.kind === 'total') return 'font-semibold bg-muted/50';
  if (r.hasChildren || r.depth < R) return 'font-semibold bg-background hover:bg-muted/60';
  return 'bg-background hover:bg-muted/60';
}

export function PivotGrid({
  layout,
  model,
  index,
  scale,
  display,
  collapsed,
  onToggle,
}: {
  layout: PivotLayout;
  model: PivotModel;
  index: PivotCellIndex;
  scale: Scale;
  display: DisplayOptions;
  collapsed: ReadonlySet<string>;
  onToggle: (key: string) => void;
}) {
  const C = layout.columns.length;
  const R = layout.rows.length;
  const M = layout.measures;
  const tabular = display.rowLayout === 'tabular' && R > 0;
  const rows = model.rows.slice(0, MAX_VISIBLE_ROWS);
  const labels = tabular ? tabularLabels(rows, R, display.repeatMemberNames) : [];

  // ---------------------------------------------------------------- header
  const cornerCells = (rowSpan: number) =>
    tabular ? (
      layout.rows.map((d, k) => (
        <th
          key={`corner-${d}`}
          rowSpan={rowSpan}
          className={`${TH} bg-muted px-3 py-2 text-left align-bottom font-semibold text-foreground ${k === 0 ? 'sticky left-0 z-30' : ''}`}
        >
          {d}
        </th>
      ))
    ) : (
      <th
        key="corner"
        rowSpan={rowSpan}
        className={`${TH} sticky left-0 z-30 min-w-64 bg-muted px-3 py-2 text-left align-bottom font-semibold text-foreground`}
      >
        {R ? layout.rows.join(' › ') : ''}
      </th>
    );

  const headerRows: React.ReactNode[] = [];
  for (let h = 0; h < C; h++) {
    const cells: React.ReactNode[] = [];
    if (h === 0) cells.push(cornerCells(C + 1));
    let k = 0;
    while (k < model.cols.length) {
      const c = model.cols[k];
      if (c.depth > h) {
        let span = 1;
        while (
          k + span < model.cols.length &&
          model.cols[k + span].depth > h &&
          pathKey(model.cols[k + span].path.slice(0, h + 1)) === pathKey(c.path.slice(0, h + 1))
        ) {
          span++;
        }
        cells.push(
          <th key={`h${h}-${k}`} colSpan={span * M.length} className={`${TH} bg-muted px-3 py-1.5 text-center font-semibold text-foreground`}>
            {c.path[h]}
          </th>,
        );
        k += span;
      } else if (c.depth === h) {
        cells.push(
          <th
            key={`h${h}-${k}`}
            colSpan={M.length}
            rowSpan={C - h}
            className={`${TH} bg-secondary px-3 py-1.5 text-center align-bottom font-semibold text-foreground`}
          >
            {h === 0 ? 'Grand total' : `${c.path[h - 1]} Total`}
          </th>,
        );
        k++;
      } else {
        k++;
      }
    }
    headerRows.push(<tr key={`hr${h}`}>{cells}</tr>);
  }
  const measureRow = (
    <tr key="measures">
      {C === 0 && cornerCells(1)}
      {model.cols.flatMap((c, ci) =>
        M.map((m) => (
          <th
            key={`m-${ci}-${m}`}
            className={`${TH} ${c.depth < C ? 'bg-secondary' : 'bg-muted'} px-3 py-1.5 text-right font-medium text-muted-foreground`}
          >
            {m}
          </th>
        )),
      )}
    </tr>
  );

  // ---------------------------------------------------------------- body
  const valueCells = (r: VisibleRow) =>
    model.cols.flatMap((c, ci) =>
      M.map((m) => {
        const raw = r.hasValues ? index.get(r.depth, r.path, c.depth, c.path, m) : null;
        return (
          <td
            key={`${ci}-${m}`}
            className={`border-b border-r px-3 py-1.5 text-right whitespace-nowrap ${c.depth < C ? 'bg-secondary/60' : ''} ${
              r.kind === 'grand' ? 'border-t-2 border-t-foreground/40' : ''
            } ${signClass(raw, m)}`}
          >
            {formatValue(raw, m, scale)}
          </td>
        );
      }),
    );

  const toggle = (r: VisibleRow, label: string) => {
    const key = pathKey(r.path);
    const open = !collapsed.has(key);
    return (
      <button
        type="button"
        onClick={() => onToggle(key)}
        className="inline-flex items-center gap-1 hover:text-primary"
        aria-expanded={open}
        title={open ? 'Collapse' : 'Expand'}
      >
        {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        {label}
      </button>
    );
  };

  const outlineHeader = (r: VisibleRow) => {
    const label =
      r.kind === 'grand' ? 'Grand total' : r.kind === 'total' ? `${r.path[r.path.length - 1]} Total` : r.path[r.path.length - 1];
    const indent = `${0.75 + Math.max(r.depth - 1, 0) * 1.25}rem`;
    return (
      <th
        scope="row"
        className={`${TH} sticky left-0 z-10 px-3 py-1.5 text-left ${r.kind === 'grand' ? 'bg-secondary border-t-2 border-t-foreground/40' : 'bg-inherit'} ${
          r.kind === 'member' && !r.hasChildren && r.depth === R ? 'font-normal' : 'font-semibold'
        }`}
        style={{ paddingLeft: indent }}
      >
        {r.kind === 'member' && r.hasChildren ? toggle(r, label) : <span className={R > 1 && r.kind === 'member' ? 'pl-[1.125rem]' : ''}>{label}</span>}
      </th>
    );
  };

  const tabularHeaders = (r: VisibleRow, cells: string[]) =>
    cells.map((text, d) => {
      const isLevelOfRow = d === r.path.length - 1 && r.kind === 'member';
      return (
        <th
          key={d}
          scope="row"
          className={`${TH} px-3 py-1.5 text-left ${d === 0 ? 'sticky left-0 z-10' : ''} ${
            r.kind === 'grand' ? 'bg-secondary border-t-2 border-t-foreground/40' : 'bg-inherit'
          } ${r.kind === 'member' && !r.hasChildren ? 'font-normal' : 'font-semibold'}`}
        >
          {isLevelOfRow && r.hasChildren ? toggle(r, text) : text}
        </th>
      );
    });

  return (
    <table className="w-max min-w-full border-separate border-spacing-0 text-sm tabular-nums">
      <thead className="sticky top-0 z-20">
        {headerRows}
        {measureRow}
      </thead>
      <tbody>
        {rows.map((r, ri) => (
          <tr key={`${r.kind}|${pathKey(r.path)}`} className={rowClass(r, R)}>
            {tabular ? tabularHeaders(r, labels[ri]) : outlineHeader(r)}
            {valueCells(r)}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
