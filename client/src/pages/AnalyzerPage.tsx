import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Card,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  Input,
  Label,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
  Skeleton,
  Switch,
  useMetricView,
} from '@databricks/appkit-ui/react';
import { Code2, Download, FileSpreadsheet, FileText, Loader2, Lock, RotateCcw, Save, Settings2, Trash2 } from 'lucide-react';
import { FieldPanel } from '../pivot/FieldPanel';
import { PivotGrid } from '../pivot/PivotGrid';
import { usePivotData, previewSql, LEAF_ROW_LIMIT } from '../pivot/usePivotData';
import {
  buildModel,
  collapseToLevel,
  exportGrid,
  toCsv,
  MAX_VISIBLE_COLUMNS,
  MAX_VISIBLE_ROWS,
  type SortMode,
} from '../pivot/model';
import { exportCsvFile, exportXlsx } from '../pivot/exportExcel';
import {
  DEFAULT_DISPLAY,
  DEFAULT_LAYOUT,
  FRESHNESS,
  METRIC_KEY,
  cellText,
  isDim,
  isMeasure,
  scaleSuffix,
  type DisplayOptions,
  type PivotFilter,
  type PivotLayout,
  type Scale,
} from '../pivot/fields';

interface SavedView {
  id: number;
  name: string;
  owner: string;
  layout: unknown;
  display: unknown;
  isShared: boolean;
  isMine: boolean;
}

interface AppConfig {
  metricView: string | null;
}

/** Validate a stored layout against the current field list (fields may have been renamed). */
export function parseLayout(raw: unknown): PivotLayout | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const arr = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  const measures = arr(o.measures).filter(isMeasure);
  if (measures.length === 0) return null;
  const filters = (Array.isArray(o.filters) ? o.filters : [])
    .map((f: unknown): PivotFilter | null => {
      if (!f || typeof f !== 'object') return null;
      const ff = f as Record<string, unknown>;
      return typeof ff.member === 'string' && isDim(ff.member) ? { member: ff.member, values: arr(ff.values) } : null;
    })
    .filter((f): f is PivotFilter => f !== null);
  return { rows: arr(o.rows).filter(isDim), columns: arr(o.columns).filter(isDim), measures, filters };
}

export function parseDisplay(raw: unknown): DisplayOptions {
  if (!raw || typeof raw !== 'object') return DEFAULT_DISPLAY;
  const o = raw as Record<string, unknown>;
  return {
    rowLayout: o.rowLayout === 'tabular' ? 'tabular' : 'outline',
    repeatMemberNames: o.repeatMemberNames === true,
    showSubtotals: o.showSubtotals !== false,
    totalsPosition: o.totalsPosition === 'bottom' ? 'bottom' : 'top',
  };
}

async function errorMessage(r: Response): Promise<string> {
  try {
    const j: unknown = await r.json();
    if (j && typeof j === 'object' && 'error' in j && typeof j.error === 'string') return j.error;
  } catch {
    /* not JSON */
  }
  return r.statusText || `HTTP ${r.status}`;
}

function useJson<T>(url: string): T | null {
  const [value, setValue] = useState<T | null>(null);
  useEffect(() => {
    fetch(url)
      .then((r) => (r.ok ? (r.json() as Promise<T>) : null))
      .then(setValue)
      .catch(() => setValue(null));
  }, [url]);
  return value;
}

function useSavedViews() {
  const [views, setViews] = useState<SavedView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    try {
      const r = await fetch('/api/views');
      if (!r.ok) throw new Error(await errorMessage(r));
      setViews((await r.json()) as SavedView[]);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { views, error, reload };
}

function Freshness({ source }: { source: string | null }) {
  const { data, loading } = useMetricView(METRIC_KEY, {
    measures: [FRESHNESS.measure],
    dimensions: [FRESHNESS.dimension],
    orderBy: [{ field: FRESHNESS.dimension, direction: 'DESC' }],
    limit: 1,
  });
  if (loading) return <Skeleton className="h-4 w-64" />;
  const row = (data?.[0] ?? null) as Record<string, unknown> | null;
  const latest = row ? cellText(row[FRESHNESS.dimension]) : null;
  return (
    <span className="text-xs text-muted-foreground">
      {latest !== null && (
        <>
          Data through <span className="font-medium text-foreground">{latest}</span> ·{' '}
        </>
      )}
      Source: <code className="text-[11px]">{source ?? 'metric view'}</code>
    </span>
  );
}

function DisplaySettings({ value, onChange, rowDims }: { value: DisplayOptions; onChange: (d: DisplayOptions) => void; rowDims: number }) {
  const tabular = value.rowLayout === 'tabular';
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button size="sm" variant="outline">
          <Settings2 className="mr-1 h-4 w-4" /> View settings
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 space-y-4">
        <div className="space-y-1.5">
          <Label>Row layout</Label>
          <Select value={value.rowLayout} onValueChange={(v) => onChange({ ...value, rowLayout: v === 'tabular' ? 'tabular' : 'outline' })}>
            <SelectTrigger className="h-8">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="outline">Outline: one indented column (hierarchy tree)</SelectItem>
              <SelectItem value="tabular">Tabular: one column per row dimension</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="flex items-start justify-between gap-3">
          <div>
            <Label htmlFor="repeat">Repeat member names</Label>
            <p className="text-xs text-muted-foreground">
              {tabular ? 'Show the parent members on every row (handy for Excel filters).' : 'Available in the tabular layout.'}
            </p>
          </div>
          <Switch
            id="repeat"
            checked={value.repeatMemberNames}
            disabled={!tabular || rowDims < 2}
            onCheckedChange={(c) => onChange({ ...value, repeatMemberNames: c })}
          />
        </div>
        <div className="flex items-start justify-between gap-3">
          <div>
            <Label htmlFor="subtotals">Show subtotals</Label>
            <p className="text-xs text-muted-foreground">Subtotal rows and columns; the grand total always shows.</p>
          </div>
          <Switch id="subtotals" checked={value.showSubtotals} onCheckedChange={(c) => onChange({ ...value, showSubtotals: c })} />
        </div>
        <div className="space-y-1.5">
          <Label>Subtotal position (outline)</Label>
          <Select
            value={value.totalsPosition}
            disabled={tabular || !value.showSubtotals}
            onValueChange={(v) => onChange({ ...value, totalsPosition: v === 'bottom' ? 'bottom' : 'top' })}
          >
            <SelectTrigger className="h-8">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="top">On the parent row (top)</SelectItem>
              <SelectItem value="bottom">In a total row below the children</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <p className="text-xs text-muted-foreground">View settings are saved with a view.</p>
      </PopoverContent>
    </Popover>
  );
}

export function AnalyzerPage() {
  const [layout, setLayout] = useState<PivotLayout>(DEFAULT_LAYOUT);
  const [display, setDisplay] = useState<DisplayOptions>(DEFAULT_DISPLAY);
  const [scale, setScale] = useState<Scale>('thousands');
  const [sort, setSort] = useState<SortMode>({ by: 'label' });
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [showSql, setShowSql] = useState(false);
  const [activeViewId, setActiveViewId] = useState<string>('');
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveName, setSaveName] = useState('');
  const [saveShared, setSaveShared] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const me = useJson<{ email: string }>('/api/whoami');
  const config = useJson<AppConfig>('/api/config');
  const { views, error: viewsError, reload } = useSavedViews();
  const pivot = usePivotData(layout);

  const model = useMemo(
    () => buildModel(layout, pivot.rowTuples, pivot.colTuples, pivot.index, collapsed, sort, display),
    [layout, pivot.rowTuples, pivot.colTuples, pivot.index, collapsed, sort, display],
  );

  const changeLayout = (l: PivotLayout) => {
    setLayout(l);
    setCollapsed(new Set());
    if (sort.by === 'measure' && !l.measures.includes(sort.measure)) setSort({ by: 'label' });
  };

  const activeView = views.find((v) => String(v.id) === activeViewId);

  const loadView = (id: string) => {
    setActiveViewId(id);
    const v = views.find((x) => String(x.id) === id);
    const l = v ? parseLayout(v.layout) : null;
    if (l) changeLayout(l);
    if (v) setDisplay(parseDisplay(v.display));
  };

  const reset = () => {
    setActiveViewId('');
    changeLayout(DEFAULT_LAYOUT);
    setDisplay(DEFAULT_DISPLAY);
    setSort({ by: 'label' });
  };

  const openSave = () => {
    setSaveName(activeView?.isMine ? activeView.name : '');
    setSaveShared(activeView?.isMine ? activeView.isShared : false);
    setSaveError(null);
    setSaveOpen(true);
  };

  const doSave = async () => {
    setSaving(true);
    setSaveError(null);
    try {
      const r = await fetch('/api/views', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: saveName, layout, display, isShared: saveShared }),
      });
      if (!r.ok) throw new Error(await errorMessage(r));
      const saved = (await r.json()) as SavedView;
      await reload();
      setActiveViewId(String(saved.id));
      setSaveOpen(false);
    } catch (e) {
      setSaveError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const doDelete = async () => {
    if (!activeView?.isMine) return;
    await fetch(`/api/views/${activeView.id}`, { method: 'DELETE' });
    setActiveViewId('');
    await reload();
  };

  const doExport = async (format: 'xlsx' | 'csv') => {
    setExporting(true);
    setExportError(null);
    try {
      const grid = exportGrid(layout, model.tree, pivot.colTuples, pivot.index, display);
      const ctx = { viewName: activeView?.name ?? null, layout, user: me?.email ?? null, source: config?.metricView ?? null };
      if (format === 'xlsx') await exportXlsx(grid, ctx);
      else exportCsvFile(toCsv(grid), ctx);
    } catch (e) {
      setExportError((e as Error).message);
    } finally {
      setExporting(false);
    }
  };

  const mine = views.filter((v) => v.isMine);
  const shared = views.filter((v) => !v.isMine);
  const hasData = pivot.rowTuples.length > 0 || layout.rows.length === 0;
  const sortValue = sort.by === 'label' ? '__label' : `${sort.measure}|${sort.descending ? 'desc' : 'asc'}`;

  return (
    <div className="flex h-[calc(100vh-7.5rem)] gap-4">
      {pivot.queries}
      <aside className="w-64 shrink-0 overflow-y-auto pr-1">
        <FieldPanel layout={layout} onChange={changeLayout} />
      </aside>

      <section className="flex min-w-0 flex-1 flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Select value={activeViewId} onValueChange={loadView}>
            <SelectTrigger className="h-8 w-60">
              <SelectValue placeholder={viewsError ? 'Saved views unavailable' : 'Open saved view…'} />
            </SelectTrigger>
            <SelectContent>
              {mine.length > 0 && (
                <SelectGroup>
                  <SelectLabel>My views</SelectLabel>
                  {mine.map((v) => (
                    <SelectItem key={v.id} value={String(v.id)}>
                      {v.name}
                      {v.isShared ? ' · shared' : ''}
                    </SelectItem>
                  ))}
                </SelectGroup>
              )}
              {shared.length > 0 && (
                <SelectGroup>
                  <SelectLabel>Shared with me</SelectLabel>
                  {shared.map((v) => (
                    <SelectItem key={v.id} value={String(v.id)}>
                      {v.name} · {v.owner.split('@')[0]}
                    </SelectItem>
                  ))}
                </SelectGroup>
              )}
              {views.length === 0 && <div className="px-2 py-1.5 text-xs text-muted-foreground">No saved views yet</div>}
            </SelectContent>
          </Select>
          <Button size="sm" variant="outline" onClick={openSave} disabled={layout.measures.length === 0}>
            <Save className="mr-1 h-4 w-4" /> Save view
          </Button>
          {activeView?.isMine && (
            <Button size="sm" variant="ghost" onClick={() => void doDelete()} aria-label="Delete view">
              <Trash2 className="h-4 w-4" />
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={reset} title="Back to the default layout">
            <RotateCcw className="h-4 w-4" />
          </Button>

          <div className="mx-1 h-6 w-px bg-border" />

          <DisplaySettings value={display} onChange={setDisplay} rowDims={layout.rows.length} />
          <Select value={scale} onValueChange={(v) => setScale(v as Scale)}>
            <SelectTrigger className="h-8 w-32">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="units">Units</SelectItem>
              <SelectItem value="thousands">Thousands</SelectItem>
              <SelectItem value="millions">Millions</SelectItem>
            </SelectContent>
          </Select>
          <Select
            value={sortValue}
            onValueChange={(v) => {
              if (v === '__label') return setSort({ by: 'label' });
              const [m, dir] = v.split('|');
              if (isMeasure(m)) setSort({ by: 'measure', measure: m, descending: dir === 'desc' });
            }}
          >
            <SelectTrigger className="h-8 w-52">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__label">Sort rows by member</SelectItem>
              {layout.measures.flatMap((m) => [
                <SelectItem key={`${m}|desc`} value={`${m}|desc`}>
                  {m}: high → low
                </SelectItem>,
                <SelectItem key={`${m}|asc`} value={`${m}|asc`}>
                  {m}: low → high
                </SelectItem>,
              ])}
            </SelectContent>
          </Select>
          <Select
            value=""
            onValueChange={(v) => setCollapsed(v === 'all' ? new Set() : collapseToLevel(model.tree, Number(v)))}
            disabled={layout.rows.length < 2}
          >
            <SelectTrigger className="h-8 w-36">
              <SelectValue placeholder="Show level…" />
            </SelectTrigger>
            <SelectContent>
              {layout.rows.slice(0, -1).map((d, i) => (
                <SelectItem key={d} value={String(i + 1)}>
                  Level {i + 1}: {d}
                </SelectItem>
              ))}
              <SelectItem value="all">All levels</SelectItem>
            </SelectContent>
          </Select>

          <div className="ml-auto flex items-center gap-2">
            {pivot.loading && (
              <span className="flex items-center gap-1 text-xs text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> Querying…
              </span>
            )}
            <Button size="sm" variant={showSql ? 'secondary' : 'ghost'} onClick={() => setShowSql((s) => !s)}>
              <Code2 className="mr-1 h-4 w-4" /> SQL
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="sm" variant="outline" disabled={!hasData || pivot.loading || exporting}>
                  {exporting ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Download className="mr-1 h-4 w-4" />} Export
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => void doExport('xlsx')}>
                  <FileSpreadsheet className="mr-2 h-4 w-4" /> Excel (.xlsx), all levels, groupable
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void doExport('csv')}>
                  <FileText className="mr-2 h-4 w-4" /> CSV, all levels
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="secondary" title="Read-only: the app never writes to the financial data">
            <Lock className="mr-1 h-3 w-3" /> Read-only
          </Badge>
          <Badge variant="secondary" title="Queries run on behalf of the signed-in user: Unity Catalog permissions apply">
            {me ? `Your permissions: ${me.email}` : 'Identity…'}
          </Badge>
          <Badge variant="outline">
            {pivot.queryCount} queries · exact subtotals · amounts in {scaleSuffix(scale)}
          </Badge>
          <Freshness source={config?.metricView ?? null} />
        </div>

        {showSql && (
          <Card className="p-3">
            <div className="mb-1 text-xs font-medium text-muted-foreground">
              Most detailed level. The app sends one such query per subtotal level; filter values are bound as parameters.
            </div>
            <pre className="overflow-x-auto text-xs leading-relaxed">{previewSql(layout, config?.metricView ?? '<metric view>')}</pre>
          </Card>
        )}
        {exportError && (
          <Alert variant="destructive">
            <AlertTitle>Export failed</AlertTitle>
            <AlertDescription>{exportError}</AlertDescription>
          </Alert>
        )}
        {pivot.truncated && (
          <Alert>
            <AlertTitle>Result capped at {LEAF_ROW_LIMIT.toLocaleString()} rows per level</AlertTitle>
            <AlertDescription>Add a filter or remove a detailed dimension to see everything.</AlertDescription>
          </Alert>
        )}
        {model.colsTruncated && (
          <Alert>
            <AlertTitle>Showing the first {MAX_VISIBLE_COLUMNS} columns</AlertTitle>
            <AlertDescription>Move a dimension from Columns to Rows, or filter it. The export contains every column.</AlertDescription>
          </Alert>
        )}
        {model.rows.length > MAX_VISIBLE_ROWS && (
          <Alert>
            <AlertTitle>Showing the first {MAX_VISIBLE_ROWS.toLocaleString()} rows</AlertTitle>
            <AlertDescription>Collapse levels or filter. The export always contains every row and column, fully expanded.</AlertDescription>
          </Alert>
        )}

        <div className="relative min-h-0 flex-1 overflow-auto rounded-lg border bg-card">
          {layout.measures.length === 0 ? (
            <Empty className="h-full">
              <EmptyHeader>
                <EmptyTitle>Add a measure</EmptyTitle>
                <EmptyDescription>Drag a measure such as Amount EUR into the Measures zone to start.</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : pivot.error ? (
            <div className="p-4">
              <Alert variant="destructive">
                <AlertTitle>Query failed</AlertTitle>
                <AlertDescription>{pivot.error}</AlertDescription>
              </Alert>
            </div>
          ) : pivot.loading && !hasData ? (
            <div className="space-y-2 p-4">
              {Array.from({ length: 10 }, (_, i) => (
                <Skeleton key={i} className="h-6 w-full" />
              ))}
            </div>
          ) : !hasData ? (
            <Empty className="h-full">
              <EmptyHeader>
                <EmptyTitle>No data for this selection</EmptyTitle>
                <EmptyDescription>Loosen a filter to see results.</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <div className={pivot.loading ? 'opacity-60 transition-opacity' : 'transition-opacity'}>
              <PivotGrid
                layout={layout}
                model={model}
                index={pivot.index}
                scale={scale}
                display={display}
                collapsed={collapsed}
                onToggle={(k) =>
                  setCollapsed((prev) => {
                    const n = new Set(prev);
                    if (n.has(k)) n.delete(k);
                    else n.add(k);
                    return n;
                  })
                }
              />
            </div>
          )}
        </div>
      </section>

      <Dialog open={saveOpen} onOpenChange={setSaveOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Save view</DialogTitle>
            <DialogDescription>
              Saves rows, columns, measures, filters and view settings. Saving under an existing name overwrites it.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="view-name">Name</Label>
              <Input id="view-name" value={saveName} onChange={(e) => setSaveName(e.target.value)} placeholder="e.g. Opex by entity, FY2026" />
            </div>
            <div className="flex items-center gap-2">
              <Switch id="view-shared" checked={saveShared} onCheckedChange={setSaveShared} />
              <Label htmlFor="view-shared">Share with everyone who uses the app</Label>
            </div>
            {saveError && <div className="text-sm text-destructive">{saveError}</div>}
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setSaveOpen(false)}>
              Cancel
            </Button>
            <Button onClick={() => void doSave()} disabled={!saveName.trim() || saving}>
              {saving && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
