// Saved pivot views ("predefined views" in SAC Analyzer terms), persisted in Lakebase Postgres.
// Each view stores the pivot layout (rows, columns, measures, filters) and the view settings
// (row layout, repeat member names, subtotals) as JSON, owned by the signed-in user
// (x-forwarded-email). Views can be shared with everyone who uses the app.
//
// This is the ONLY data the app writes. The financial data itself is read-only: the app reads the
// Unity Catalog metric view on behalf of the user and never writes to Unity Catalog.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { Application, Request, Response } from 'express';

interface AppKitWithLakebase {
  lakebase: {
    query(text: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
  };
  server: {
    extend(fn: (app: Application) => void): void;
  };
}

// Separate schema for local dev so a locally-created schema (owned by the developer)
// never collides with the one the app service principal owns in production.
const SCHEMA = process.env.NODE_ENV === 'production' ? 'analyzer_views' : 'analyzer_views_dev';

const SETUP_SQL = [
  `CREATE SCHEMA IF NOT EXISTS ${SCHEMA}`,
  `CREATE TABLE IF NOT EXISTS ${SCHEMA}.saved_views (
     id          SERIAL PRIMARY KEY,
     owner_email TEXT        NOT NULL,
     name        TEXT        NOT NULL,
     layout      JSONB       NOT NULL,
     display     JSONB       NOT NULL DEFAULT '{}'::jsonb,
     is_shared   BOOLEAN     NOT NULL DEFAULT false,
     created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  // views saved before view settings existed
  `ALTER TABLE ${SCHEMA}.saved_views ADD COLUMN IF NOT EXISTS display JSONB NOT NULL DEFAULT '{}'::jsonb`,
  `CREATE INDEX IF NOT EXISTS saved_views_owner_idx ON ${SCHEMA}.saved_views (owner_email)`,
];

/** The metric view the app reads, from config/metric-views/definitions.json (single source). */
function metricViewSource(): string | null {
  try {
    const raw = JSON.parse(readFileSync(join(process.cwd(), 'config', 'metric-views', 'definitions.json'), 'utf8')) as {
      metricViews?: Record<string, { source?: string }>;
    };
    return Object.values(raw.metricViews ?? {})[0]?.source ?? null;
  } catch {
    return null;
  }
}
const METRIC_VIEW_SOURCE = metricViewSource();

const FilterSchema = z.object({
  member: z.string().min(1),
  values: z.array(z.string()).max(1000),
});

const LayoutSchema = z.object({
  rows: z.array(z.string()).max(6),
  columns: z.array(z.string()).max(3),
  measures: z.array(z.string()).min(1).max(10),
  filters: z.array(FilterSchema).max(20),
});

const DisplaySchema = z
  .object({
    rowLayout: z.enum(['outline', 'tabular']),
    repeatMemberNames: z.boolean(),
    showSubtotals: z.boolean(),
    totalsPosition: z.enum(['top', 'bottom']),
  })
  .partial();

const SaveBody = z.object({
  name: z.string().trim().min(1).max(80),
  layout: LayoutSchema,
  display: DisplaySchema.default({}),
  isShared: z.boolean().default(false),
});

/**
 * The signed-in user, from the headers the Databricks Apps proxy sets on every request
 * (the app is only reachable through that proxy). In production a request without them is
 * rejected (null -> 401); only local development (`npm run dev`) falls back to a fixed user.
 */
/** Anything that exposes request headers (an Express Request, or a stub in tests). */
export interface HeaderSource {
  header(name: string): string | undefined;
}

export function currentUser(req: HeaderSource, production = process.env.NODE_ENV === 'production'): { email: string; name: string | null } | null {
  const email = req.header('x-forwarded-email') ?? req.header('x-forwarded-preferred-username');
  if (!email) return production ? null : { email: 'local-dev@localhost', name: null };
  return { email, name: req.header('x-forwarded-preferred-username') ?? null };
}

/** The user's email, or sends 401 and returns null. */
function requireUser(req: Request, res: Response): string | null {
  const user = currentUser(req);
  if (!user) {
    res.status(401).json({ error: 'Not signed in' });
    return null;
  }
  return user.email;
}

function toView(row: Record<string, unknown>, me: string) {
  return {
    id: Number(row.id),
    name: String(row.name),
    owner: String(row.owner_email),
    layout: row.layout,
    display: row.display ?? {},
    isShared: row.is_shared === true || row.is_shared === 'true',
    isMine: row.owner_email === me,
    updatedAt: row.updated_at,
  };
}

export async function setupViewsRoutes(appkit: AppKitWithLakebase) {
  try {
    for (const stmt of SETUP_SQL) await appkit.lakebase.query(stmt);
    console.log(`[views] ${SCHEMA}.saved_views ready`);
  } catch (err) {
    console.warn('[views] Lakebase setup failed:', (err as Error).message);
  }

  appkit.server.extend((app) => {
    app.get('/api/whoami', (req, res) => {
      const user = currentUser(req);
      if (!user) {
        res.status(401).json({ error: 'Not signed in' });
        return;
      }
      res.json(user);
    });

    app.get('/api/config', (_req, res) => {
      res.json({ metricView: METRIC_VIEW_SOURCE, readOnly: true });
    });

    app.get('/api/views', async (req, res) => {
      const me = requireUser(req, res);
      if (!me) return;
      try {
        const { rows } = await appkit.lakebase.query(
          `SELECT id, owner_email, name, layout, display, is_shared, updated_at
             FROM ${SCHEMA}.saved_views
            WHERE owner_email = $1 OR is_shared
            ORDER BY (owner_email = $1) DESC, updated_at DESC`,
          [me],
        );
        res.json(rows.map((r) => toView(r, me)));
      } catch (err) {
        console.error('[views] list failed', err);
        res.status(500).json({ error: 'Could not load saved views' });
      }
    });

    app.post('/api/views', async (req, res) => {
      const me = requireUser(req, res);
      if (!me) return;
      const parsed = SaveBody.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid view', details: parsed.error.issues.map((i) => i.path.join('.')) });
        return;
      }
      const { name, layout, display, isShared } = parsed.data;
      try {
        // Upsert by (owner, name): saving under an existing name overwrites it.
        const existing = await appkit.lakebase.query(
          `SELECT id FROM ${SCHEMA}.saved_views WHERE owner_email = $1 AND name = $2`,
          [me, name],
        );
        const result =
          existing.rows.length > 0
            ? await appkit.lakebase.query(
                `UPDATE ${SCHEMA}.saved_views SET layout = $1, display = $2, is_shared = $3, updated_at = NOW()
                  WHERE id = $4 RETURNING id, owner_email, name, layout, display, is_shared, updated_at`,
                [JSON.stringify(layout), JSON.stringify(display), isShared, existing.rows[0].id],
              )
            : await appkit.lakebase.query(
                `INSERT INTO ${SCHEMA}.saved_views (owner_email, name, layout, display, is_shared)
                 VALUES ($1, $2, $3, $4, $5) RETURNING id, owner_email, name, layout, display, is_shared, updated_at`,
                [me, name, JSON.stringify(layout), JSON.stringify(display), isShared],
              );
        res.status(201).json(toView(result.rows[0], me));
      } catch (err) {
        console.error('[views] save failed', err);
        res.status(500).json({ error: 'Could not save view' });
      }
    });

    app.delete('/api/views/:id', async (req, res) => {
      const me = requireUser(req, res);
      if (!me) return;
      const id = Number.parseInt(req.params.id, 10);
      if (Number.isNaN(id)) {
        res.status(400).json({ error: 'Invalid id' });
        return;
      }
      try {
        const { rows } = await appkit.lakebase.query(
          `DELETE FROM ${SCHEMA}.saved_views WHERE id = $1 AND owner_email = $2 RETURNING id`,
          [id, me],
        );
        if (rows.length === 0) {
          res.status(404).json({ error: 'View not found or not yours' });
          return;
        }
        res.status(204).end();
      } catch (err) {
        console.error('[views] delete failed', err);
        res.status(500).json({ error: 'Could not delete view' });
      }
    });
  });
}
