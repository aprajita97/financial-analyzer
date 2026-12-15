import { useState } from 'react';
import {
  Badge,
  Button,
  Checkbox,
  Input,
  Popover,
  PopoverContent,
  PopoverTrigger,
  ScrollArea,
  Skeleton,
  useMetricView,
} from '@databricks/appkit-ui/react';
import { Columns3, Filter, GitBranch, GripVertical, Hash, Rows3, Sigma, Type, X } from 'lucide-react';
import {
  DIMENSIONS,
  HIERARCHIES,
  MAX_COLUMN_DIMS,
  MAX_ROW_DIMS,
  MEASURES,
  METRIC_KEY,
  hierarchyById,
  cellText,
  hierarchyOf,
  isDim,
  type Dim,
  type PivotLayout,
} from './fields';
import { moveField, placeHierarchy, swapAxes, type Zone } from './model';

type Source = Zone | 'list';
type Kind = 'dim' | 'measure' | 'hierarchy';

interface DragPayload {
  /** a dimension or measure name, or `hierarchy:<id>` */
  field: string;
  from: Source;
}

const MIME = 'application/x-financial-analyzer-field';
const HIERARCHY = 'hierarchy:';

function setDrag(e: React.DragEvent, p: DragPayload) {
  e.dataTransfer.setData(MIME, JSON.stringify(p));
  e.dataTransfer.setData('text/plain', p.field);
  e.dataTransfer.effectAllowed = 'move';
}

function getDrag(e: React.DragEvent): DragPayload | null {
  try {
    const raw = e.dataTransfer.getData(MIME);
    if (!raw) return null;
    const p: unknown = JSON.parse(raw);
    if (p && typeof p === 'object' && 'field' in p && 'from' in p) {
      const { field, from } = p as { field: unknown; from: unknown };
      if (typeof field === 'string' && typeof from === 'string') return { field, from: from as Source };
    }
  } catch {
    /* not ours */
  }
  return null;
}

/** Applies a drop to the layout (pure; exported for tests). */
export function applyDrop(layout: PivotLayout, p: DragPayload, zone: Zone | 'list', before?: string): PivotLayout {
  if (p.field.startsWith(HIERARCHY)) {
    const h = hierarchyById(p.field.slice(HIERARCHY.length));
    if (!h || (zone !== 'rows' && zone !== 'columns')) return layout;
    return placeHierarchy(layout, h, zone, before);
  }
  if (p.from === 'filters' && zone !== 'filters') {
    const withoutFilter = { ...layout, filters: layout.filters.filter((f) => f.member !== p.field) };
    return zone === 'list' ? withoutFilter : moveField(withoutFilter, p.field, zone, before);
  }
  return moveField(layout, p.field, zone, before);
}

const KIND_STYLE: Record<Kind, string> = {
  measure: 'border-l-4 border-l-primary',
  dim: 'border-l-4 border-l-muted-foreground/50',
  hierarchy: 'border-l-4 border-l-muted-foreground border-dashed',
};

function FieldChip({
  field,
  label,
  from,
  kind,
  hint,
  onRemove,
  onDropBefore,
  extra,
}: {
  field: string;
  label?: string;
  from: Source;
  kind: Kind;
  hint?: string;
  onRemove?: () => void;
  onDropBefore?: (p: DragPayload) => void;
  extra?: React.ReactNode;
}) {
  const [over, setOver] = useState(false);
  const Icon = kind === 'measure' ? Hash : kind === 'hierarchy' ? GitBranch : Type;
  return (
    <div
      draggable
      onDragStart={(e) => setDrag(e, { field, from })}
      onDragOver={(e) => {
        if (!onDropBefore) return;
        e.preventDefault();
        e.stopPropagation();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        if (!onDropBefore) return;
        e.preventDefault();
        e.stopPropagation();
        setOver(false);
        const p = getDrag(e);
        if (p) onDropBefore(p);
      }}
      className={`group flex cursor-grab select-none items-center gap-1.5 rounded-md border bg-card px-2 py-1 text-sm active:cursor-grabbing ${
        over ? 'border-primary ring-1 ring-primary' : ''
      } ${KIND_STYLE[kind]}`}
      title={hint ?? `Drag "${label ?? field}"`}
      data-field={label ?? field}
    >
      <GripVertical className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
      <Icon className={`h-3.5 w-3.5 shrink-0 ${kind === 'measure' ? 'text-primary' : 'text-muted-foreground'}`} />
      <span className="truncate">{label ?? field}</span>
      {extra}
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          className="ml-auto rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
          aria-label={`Remove ${label ?? field}`}
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}

function DropZone({
  zone,
  title,
  icon,
  hint,
  onDropField,
  children,
}: {
  zone: Zone;
  title: string;
  icon: React.ReactNode;
  hint: string;
  onDropField: (p: DragPayload, zone: Zone) => void;
  children: React.ReactNode[];
}) {
  const [over, setOver] = useState(false);
  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const p = getDrag(e);
        if (p) onDropField(p, zone);
      }}
      className={`rounded-lg border-2 border-dashed p-2 transition-colors ${over ? 'border-primary bg-primary/5' : 'border-border'}`}
      data-zone={zone}
    >
      <div className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        {icon}
        {title}
      </div>
      <div className="flex min-h-9 flex-col gap-1.5">
        {children}
        {children.length === 0 && <div className="py-1.5 text-center text-xs text-muted-foreground">{hint}</div>}
      </div>
    </div>
  );
}

function FilterValues({ member, selected, onChange }: { member: Dim; selected: string[]; onChange: (values: string[]) => void }) {
  const [search, setSearch] = useState('');
  const { data, loading, error } = useMetricView(METRIC_KEY, {
    measures: [MEASURES[0].key],
    dimensions: [member],
    orderBy: [{ field: member, direction: 'ASC' }],
    limit: 2000,
  });
  const values = (data ?? [])
    .map((r) => cellText((r as Record<string, unknown>)[member]))
    .filter((v): v is string => v !== null);
  const shown = values.filter((v) => v.toLowerCase().includes(search.toLowerCase()));
  const sel = new Set(selected);
  return (
    <div className="w-72 space-y-2">
      <Input placeholder={`Search ${member}…`} value={search} onChange={(e) => setSearch(e.target.value)} className="h-8" />
      <div className="flex justify-between text-xs">
        <button type="button" className="text-primary hover:underline" onClick={() => onChange(Array.from(new Set([...selected, ...shown])))}>
          Select shown
        </button>
        <button type="button" className="text-primary hover:underline" onClick={() => onChange([])}>
          Clear (all members)
        </button>
      </div>
      <ScrollArea className="h-60 rounded border">
        <div className="p-1">
          {loading && (
            <div className="space-y-1 p-1">
              {Array.from({ length: 6 }, (_, i) => (
                <Skeleton key={i} className="h-5 w-full" />
              ))}
            </div>
          )}
          {error && <div className="p-2 text-xs text-destructive">Could not load members: {error}</div>}
          {!loading &&
            shown.map((v) => (
              <label key={v} className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-sm hover:bg-muted">
                <Checkbox checked={sel.has(v)} onCheckedChange={(c) => onChange(c ? [...selected, v] : selected.filter((x) => x !== v))} />
                <span className="truncate">{v}</span>
              </label>
            ))}
          {!loading && !error && shown.length === 0 && <div className="p-2 text-xs text-muted-foreground">No members</div>}
        </div>
      </ScrollArea>
    </div>
  );
}

/** Small "level n of hierarchy" hint next to a placed dimension. */
function levelHint(d: Dim): string | undefined {
  const h = hierarchyOf(d);
  if (!h) return undefined;
  return `Level ${h.levels.indexOf(d) + 1} of ${h.levels.length} · ${h.name}`;
}

export function FieldPanel({ layout, onChange }: { layout: PivotLayout; onChange: (l: PivotLayout) => void }) {
  const used = new Set<string>([...layout.rows, ...layout.columns, ...layout.measures]);
  const groups = Array.from(new Set(DIMENSIONS.map((d) => d.group)));
  const drop = (p: DragPayload, zone: Zone, before?: string) => onChange(applyDrop(layout, p, zone, before));

  const zoneChips = (zone: 'rows' | 'columns' | 'measures') =>
    layout[zone].map((f) => {
      const h = isDim(f) ? hierarchyOf(f) : undefined;
      return (
        <FieldChip
          key={f}
          field={f}
          from={zone}
          kind={zone === 'measures' ? 'measure' : 'dim'}
          hint={isDim(f) ? levelHint(f) : undefined}
          onRemove={() => onChange(moveField(layout, f, 'list'))}
          onDropBefore={(p) => drop(p, zone, f)}
          extra={
            h && isDim(f) ? <span className="ml-auto text-[10px] text-muted-foreground">L{h.levels.indexOf(f) + 1}</span> : undefined
          }
        />
      );
    });

  return (
    <div className="flex h-full flex-col gap-3">
      <div
        className="rounded-lg border bg-card p-2"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          const p = getDrag(e);
          if (p && p.from !== 'list') onChange(applyDrop(layout, p, 'list'));
        }}
      >
        <div className="mb-1 px-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Fields <span className="font-normal normal-case">· drag to a zone, double-click to add</span>
        </div>
        <ScrollArea className="h-[min(44vh,440px)]">
          <div className="space-y-2 pr-2">
            <div>
              <div className="px-1 py-0.5 text-xs font-medium text-primary">Measures</div>
              <div className="flex flex-col gap-1">
                {MEASURES.filter((m) => !used.has(m.key)).map((m) => (
                  <div key={m.key} onDoubleClick={() => onChange(moveField(layout, m.key, 'measures'))}>
                    <FieldChip field={m.key} from="list" kind="measure" hint={m.description} />
                  </div>
                ))}
              </div>
            </div>
            <div>
              <div className="px-1 py-0.5 text-xs font-medium text-muted-foreground">Hierarchies</div>
              <div className="flex flex-col gap-1">
                {HIERARCHIES.map((h) => (
                  <div key={h.id} onDoubleClick={() => onChange(placeHierarchy(layout, h, 'rows'))}>
                    <FieldChip
                      field={`${HIERARCHY}${h.id}`}
                      label={h.name}
                      from="list"
                      kind="hierarchy"
                      hint={`Places all levels: ${h.levels.join(' › ')}`}
                    />
                  </div>
                ))}
              </div>
            </div>
            {groups.map((g) => {
              const dims = DIMENSIONS.filter((d) => d.group === g && !used.has(d.key));
              if (dims.length === 0) return null;
              return (
                <div key={g}>
                  <div className="px-1 py-0.5 text-xs font-medium text-muted-foreground">{g}</div>
                  <div className="flex flex-col gap-1">
                    {dims.map((d) => (
                      <div key={d.key} onDoubleClick={() => onChange(moveField(layout, d.key, 'rows'))}>
                        <FieldChip field={d.key} from="list" kind="dim" hint={levelHint(d.key)} />
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </ScrollArea>
      </div>

      <DropZone zone="filters" title="Filters" icon={<Filter className="h-3.5 w-3.5" />} hint="Drop a dimension to filter" onDropField={drop}>
        {layout.filters.map((f) => (
          <Popover key={f.member}>
            <FieldChip
              field={f.member}
              from="filters"
              kind="dim"
              onRemove={() => onChange({ ...layout, filters: layout.filters.filter((x) => x.member !== f.member) })}
              extra={
                <PopoverTrigger asChild>
                  <button type="button" className="ml-1" aria-label={`Edit ${f.member} filter`}>
                    <Badge variant={f.values.length ? 'default' : 'secondary'} className="px-1.5 py-0 text-[10px]">
                      {f.values.length ? `${f.values.length} selected` : 'All'}
                    </Badge>
                  </button>
                </PopoverTrigger>
              }
            />
            <PopoverContent align="start" className="w-auto">
              <FilterValues
                member={f.member}
                selected={f.values}
                onChange={(values) => onChange({ ...layout, filters: layout.filters.map((x) => (x.member === f.member ? { ...x, values } : x)) })}
              />
            </PopoverContent>
          </Popover>
        ))}
      </DropZone>
      <DropZone zone="rows" title={`Rows (max ${MAX_ROW_DIMS})`} icon={<Rows3 className="h-3.5 w-3.5" />} hint="Drop dimensions or a hierarchy" onDropField={drop}>
        {zoneChips('rows')}
      </DropZone>
      <DropZone
        zone="columns"
        title={`Columns (max ${MAX_COLUMN_DIMS})`}
        icon={<Columns3 className="h-3.5 w-3.5" />}
        hint="Drop dimensions or a hierarchy"
        onDropField={drop}
      >
        {zoneChips('columns')}
      </DropZone>
      <DropZone zone="measures" title="Measures" icon={<Sigma className="h-3.5 w-3.5" />} hint="Drop measures here" onDropField={drop}>
        {zoneChips('measures')}
      </DropZone>

      <Button variant="ghost" size="sm" className="self-start text-muted-foreground" onClick={() => onChange(swapAxes(layout))}>
        ⇄ Swap rows / columns
      </Button>
    </div>
  );
}

