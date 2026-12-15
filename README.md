# Financial Analyzer

A **read-only, drag-and-drop pivot** for financial actuals, in the style of the SAP Analytics Cloud
(SAC) Analyzer, running as a **Databricks App** on a governed **Unity Catalog metric view**.

> **Status: non-production boilerplate.** Sample code provided "as is", without warranty or
> support, as a starting point for your team to adapt and harden. See [Limitations](#limitations).

## What it does

| Feature | How |
|---|---|
| Drag and drop | Drag dimensions, **hierarchies** and measures onto **Rows**, **Columns**, **Measures** and **Filters**. Double-click adds a field; drop on a placed field to insert before it; drag back to the list to remove. |
| Hierarchies | Account (Statement line › Account group › GL account), Entity (Region › Country › Legal entity), Cost centre, Time. Dropping a hierarchy places all its levels; expand/collapse per member, **Show level…** to drill to a level. |
| View settings | **Outline** (indented tree) or **Tabular** (one column per row dimension), **Repeat member names**, show/hide **subtotals**, subtotal on the parent row or in a total row below. |
| Exact totals | Every subtotal and the grand total is computed by the SQL warehouse (one query per grouping level), so ratios such as *Margin %* are correct on every level, never "summed" in the browser. |
| Filters | Member search, select / clear; several filters combine with AND. |
| Saved views | Save the layout, filters and view settings under a name; keep it private or share it with everyone who uses the app. |
| Export | **Excel (.xlsx)** or **CSV**, always the **full pivot**: every level of every hierarchy and every column, whatever is collapsed on screen. Excel files have **row groups** (fold levels with +/−), **filter dropdowns**, merged column headers, number formats, bold totals and frozen headers. |
| Read-only and governed | The app never writes financial data. Pivot queries run **on behalf of the signed-in user**, so Unity Catalog grants, row filters and column masks on your source apply to every number. The SQL behind a pivot is visible (**SQL** button). |
| Other | Units / thousands / millions, sort by member or by any measure, "data through" indicator. |

## How it works

```
Browser (React, drag & drop)
   │  POST /api/analytics/metric/actuals  {measures, dimensions, filter}   ← one per subtotal level
   ▼
Databricks App (Node, AppKit)  ── on behalf of the user ──►  SQL warehouse ──► UC metric view ──► your actuals table
   │
   └── saved views only ──► Lakebase Postgres (schema analyzer_views)
```

- **AppKit** (`@databricks/appkit`, `@databricks/appkit-ui`) builds `SELECT MEASURE(...) ... GROUP BY ALL`
  against the metric view; filter values are bound parameters, never concatenated into SQL.
- **Metric view** = the governed semantic layer: measure definitions live in Unity Catalog, not in the
  app. The same view can back AI/BI dashboards, Genie and the Excel add-in.
- **Lakebase** stores only the saved views (one table, created on start-up).

### Files you will touch

| File | What |
|---|---|
| `config/metric-views/definitions.json` | Which metric view the app reads (`source`), and `executor: user` (on behalf of the user). |
| `client/src/pivot/fields.ts` | Field list: dimension groups, **hierarchies**, measure formats, default layout, title, currency. |
| `data/02_metric_view.sql` | The demo metric view; `data/03_your_data_template.sql` is the template for your own. |
| `databricks.yml`, `targets/*.yml` | Deployment (bundle) and one target per workspace. |
| `server/routes/views-routes.ts` | Saved-views API (Lakebase). |
| `client/src/pivot/model.ts` | Pure pivot logic (rows, columns, totals, export grid), unit-tested in `model.test.ts`. |

## Run it

### Prerequisites
- Databricks CLI ≥ 0.250 (`databricks -v`), Node.js 22+, a CLI profile (`databricks auth login --profile <p>`).
- A SQL warehouse (serverless recommended) and a **Lakebase** project (for saved views):
  `databricks postgres create-project financial-analyzer --profile <p>`.
- Workspace preview **Databricks Apps – On-behalf-of-user authorization** enabled.

### 1. Data (demo or your own)
Demo data (synthetic GL actuals, ~45k rows) plus the metric view, in `<catalog>.financial_analyzer`:

```bash
python3 scripts/setup_data.py --profile <p> --warehouse <warehouse-id> --catalog <catalog>
```

For your own data see [Use your own data](#use-your-own-data). Then set `source` in
`config/metric-views/definitions.json` to `<catalog>.<schema>.<metric_view>`.

### 2. Deploy
```bash
cp targets/example.yml.example targets/dev.yml     # fill in host, warehouse id, Lakebase branch/database
npm install
databricks apps deploy -t dev --profile <p>        # validates, builds and deploys; prints the URL
```

The first build runs `DESCRIBE QUERY` against the metric view **as the app's service principal**
(type generation). Grant it read access once, after the app exists:

```bash
SP=$(databricks apps get financial-analyzer --profile <p> -o json | jq -r .service_principal_client_id)
# in SQL:  GRANT USE CATALOG ON CATALOG <catalog> TO `<SP>`;
#          GRANT USE SCHEMA, SELECT ON SCHEMA <catalog>.<schema> TO `<SP>`;
python3 scripts/setup_data.py ... --grant-to $SP      # or let the script do it (demo data)
databricks apps deploy -t dev --profile <p>           # deploy again if the first build failed on this
```

Give users **CAN_USE** on the app (Apps UI → Permissions) and `SELECT` on the metric view and its source.

### 3. Local development
```bash
cp .env.example .env        # set DATABRICKS_CONFIG_PROFILE, DATABRICKS_WAREHOUSE_ID, PG*/LAKEBASE_ENDPOINT
npm install
npm run dev                 # http://localhost:8000, queries run with your CLI identity
npm test                    # unit tests (pivot, Excel writer) and API tests (saved views, identity)
npm run typecheck && npm run lint
```

## Use your own data

1. **One source at the analysis grain**, e.g. GL actuals per period × company code × GL account ×
   cost centre, with the hierarchy levels as columns. Finance data that arrives through SAP Business
   Data Cloud (customer-managed data products) usually needs a thin view on top to join master-data
   texts and the account hierarchy levels.
2. **Metric view** on it: copy `data/03_your_data_template.sql`. One dimension per hierarchy level;
   measures as SQL aggregates (`SUM`, `COUNT`, `FILTER (WHERE ...)`, ratios with `try_divide`).
3. **Register** it in `config/metric-views/definitions.json` (`source`).
4. **Field list** in `client/src/pivot/fields.ts`: `DIMENSIONS` (with groups), `HIERARCHIES` (levels top
   to bottom), `MEASURES` (format, sign colouring, scaling), `DEFAULT_LAYOUT`, `FRESHNESS`.
5. `npm run typegen` (checks every name against the live view; a typo is a compile error), then deploy.

Keep dimension and measure **names stable** once people save views: saved layouts refer to them
(a renamed field is dropped from a saved view when it is opened).

## Security and dependencies

- **Identity:** the app trusts only the user headers that the Databricks Apps proxy sets on every
  request (the app is not reachable around it). In production a request without them gets **401**;
  only `npm run dev` falls back to a fixed local user. Saved views can be changed or deleted by
  their owner only.
- **Data access:** every pivot query runs on behalf of the user (`executor: user`); filter values are
  bound parameters. The app's service principal only needs `SELECT` for build-time type generation.
- **Dependencies:** AppKit `0.112.2`, all versions pinned in `package-lock.json` (public npm registry).
  `npm audit --omit=dev` at hand-over: 0 critical, 0 high, 7 moderate (test runner and transitive
  file-globbing libraries, no fix available yet). AppKit's telemetry dependency `systeminformation` is
  pinned to a patched release via `overrides` in `package.json`.
- **Keeping it current:** `.github/workflows/ci.yml` runs lint, AppKit lint, typecheck, tests, build and
  `npm run audit:prod` (fails on high/critical) on every push and pull request; `.github/dependabot.yml`
  proposes dependency updates weekly.
- **Internal npm mirror?** If your Databricks Apps builds install through a company npm mirror, every
  version in `package-lock.json` must be available there, otherwise the build fails with
  `404 ... is not in this registry`. This version was verified with typecheck, tests, a production
  build and an end-to-end browser test against a workspace; an earlier AppKit (0.76.1) ran on Databricks
  Apps with the same code.

## Limitations

This is a boilerplate; known gaps you may want to close before production:

- **Hierarchies are level-based** (one column per level). Parent–child (ragged) hierarchies need to be
  flattened into level columns in the source view first.
- **No calculated measures in the UI**: measures come from the metric view (add them there).
- **Large pivots**: each level is capped at 20,000 result rows (a banner says so); the grid shows the
  first 3,000 rows and 80 columns, while the export always contains everything. Filter for big layouts.
- **No conditional formatting** beyond sign colouring; no charts.
- **Saved views** are per user or shared with everyone; no sharing with specific groups yet.
- **Not load-tested, not security-reviewed.** Review authentication, permissions, logging and
  dependency versions (`npm audit`) before production; add monitoring and an owner.

## Project layout

```
client/src/pages/AnalyzerPage.tsx   page: toolbar, saved views, view settings, export
client/src/pivot/                   fields.ts (config) · model.ts (logic) · PivotGrid.tsx · FieldPanel.tsx
                                    usePivotData.tsx (one metric-view query per level) · exportExcel.ts
server/                             server.ts (AppKit: analytics, lakebase, server) · routes/views-routes.ts
config/metric-views/                definitions.json (which metric view)
data/                               demo data, demo metric view, template for your own data
scripts/setup_data.py               loads the demo data through the SQL Statement API
databricks.yml, targets/            bundle and deploy targets
```

---
Sample code, provided "as is" without warranty or support; not a Databricks product. Built with
[Databricks AppKit](https://github.com/databricks/appkit) (Apache-2.0); third-party packages keep their
own licenses (`package.json`, `npm ls`).
