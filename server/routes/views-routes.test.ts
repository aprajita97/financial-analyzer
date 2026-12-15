import type { AddressInfo } from 'node:net';
import express, { type Application } from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { currentUser, setupViewsRoutes, type HeaderSource } from './views-routes';

const req = (headers: Record<string, string>): HeaderSource => ({ header: (name: string) => headers[name.toLowerCase()] });

describe('currentUser', () => {
  it('takes the identity the Databricks Apps proxy forwards', () => {
    expect(currentUser(req({ 'x-forwarded-email': 'anna@corp.example' }), true)).toEqual({ email: 'anna@corp.example', name: null });
  });
  it('rejects a request without identity in production', () => {
    expect(currentUser(req({}), true)).toBeNull();
  });
  it('falls back to a fixed user only in local development', () => {
    expect(currentUser(req({}), false)?.email).toBe('local-dev@localhost');
  });
});

// ------------------------------------------------------------------ routes against an in-memory store
interface Row {
  id: number;
  owner_email: string;
  name: string;
  layout: unknown;
  display: unknown;
  is_shared: boolean;
  updated_at: string;
}

const record = (r: Row): Record<string, unknown> => ({ ...r });

/** Just enough of `appkit.lakebase.query` for the statements the routes send. */
function fakeLakebase() {
  const rows: Row[] = [];
  let next = 1;
  const query = (text: string, params: unknown[] = []): Promise<{ rows: Record<string, unknown>[] }> => {
    const sql = text.replace(/\s+/g, ' ').trim();
    if (/^(CREATE|ALTER)/.test(sql)) return Promise.resolve({ rows: [] });
    if (sql.startsWith('SELECT id FROM')) {
      return Promise.resolve({ rows: rows.filter((r) => r.owner_email === params[0] && r.name === params[1]).map((r) => ({ id: r.id })) });
    }
    if (sql.startsWith('SELECT')) {
      const me = params[0];
      return Promise.resolve({ rows: rows.filter((r) => r.owner_email === me || r.is_shared).map(record) });
    }
    if (sql.startsWith('INSERT')) {
      const [owner, name, layout, display, shared] = params as [string, string, string, string, boolean];
      const row: Row = {
        id: next++,
        owner_email: owner,
        name,
        layout: JSON.parse(layout) as unknown,
        display: JSON.parse(display) as unknown,
        is_shared: shared,
        updated_at: new Date().toISOString(),
      };
      rows.push(row);
      return Promise.resolve({ rows: [record(row)] });
    }
    if (sql.startsWith('UPDATE')) {
      const [layout, display, shared, id] = params as [string, string, boolean, number];
      const row = rows.find((r) => r.id === id)!;
      row.layout = JSON.parse(layout) as unknown;
      row.display = JSON.parse(display) as unknown;
      row.is_shared = shared;
      return Promise.resolve({ rows: [record(row)] });
    }
    if (sql.startsWith('DELETE')) {
      const at = rows.findIndex((r) => r.id === params[0] && r.owner_email === params[1]);
      if (at < 0) return Promise.resolve({ rows: [] });
      const [gone] = rows.splice(at, 1);
      return Promise.resolve({ rows: [{ id: gone.id }] });
    }
    return Promise.reject(new Error(`unexpected SQL: ${sql}`));
  };
  return { query };
}

const LAYOUT = { rows: ['Statement Line'], columns: ['Quarter'], measures: ['Amount EUR'], filters: [] };

let close: (() => void) | null = null;
afterEach(() => close?.());

async function start(production: boolean) {
  process.env.NODE_ENV = production ? 'production' : 'test';
  const app = express();
  app.use(express.json());
  await setupViewsRoutes({ lakebase: fakeLakebase(), server: { extend: (fn: (a: Application) => void) => fn(app) } });
  const server = app.listen(0);
  close = () => server.close();
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (path: string, user?: string, init: RequestInit = {}) =>
    fetch(`${base}${path}`, {
      ...init,
      headers: { 'content-type': 'application/json', ...(user ? { 'x-forwarded-email': user } : {}), ...(init.headers ?? {}) },
    });
  return call;
}

describe('saved-views API', () => {
  it('returns 401 without identity in production', async () => {
    const call = await start(true);
    expect((await call('/api/views')).status).toBe(401);
    expect((await call('/api/whoami')).status).toBe(401);
    expect((await call('/api/views', undefined, { method: 'POST', body: JSON.stringify({ name: 'x', layout: LAYOUT }) })).status).toBe(401);
  });

  it('saves, shares, lists and lets only the owner delete', async () => {
    const call = await start(true);
    const created = await call('/api/views', 'anna@corp.example', {
      method: 'POST',
      body: JSON.stringify({ name: 'Opex', layout: LAYOUT, display: { rowLayout: 'tabular', repeatMemberNames: true }, isShared: true }),
    });
    expect(created.status).toBe(201);
    const view = (await created.json()) as { id: number; isMine: boolean; display: { repeatMemberNames: boolean } };
    expect(view.isMine).toBe(true);
    expect(view.display.repeatMemberNames).toBe(true);

    const seenByBen = (await (await call('/api/views', 'ben@corp.example')).json()) as { id: number; isMine: boolean }[];
    expect(seenByBen.map((v) => [v.id, v.isMine])).toEqual([[view.id, false]]);

    expect((await call(`/api/views/${view.id}`, 'ben@corp.example', { method: 'DELETE' })).status).toBe(404);
    expect((await call(`/api/views/${view.id}`, 'anna@corp.example', { method: 'DELETE' })).status).toBe(204);
    expect(await (await call('/api/views', 'anna@corp.example')).json()).toEqual([]);
  });

  it('overwrites a view saved again under the same name', async () => {
    const call = await start(true);
    const save = (isShared: boolean) =>
      call('/api/views', 'anna@corp.example', { method: 'POST', body: JSON.stringify({ name: 'Opex', layout: LAYOUT, isShared }) });
    const first = (await (await save(false)).json()) as { id: number };
    const second = (await (await save(true)).json()) as { id: number; isShared: boolean };
    expect(second.id).toBe(first.id);
    expect(second.isShared).toBe(true);
  });

  it('rejects invalid input', async () => {
    const call = await start(true);
    const post = (body: unknown) => call('/api/views', 'anna@corp.example', { method: 'POST', body: JSON.stringify(body) });
    expect((await post({ name: '', layout: LAYOUT })).status).toBe(400);
    expect((await post({ name: 'x', layout: { ...LAYOUT, measures: [] } })).status).toBe(400);
    expect((await post({ name: 'x'.repeat(81), layout: LAYOUT })).status).toBe(400);
    expect((await post({ name: 'x', layout: LAYOUT, display: { rowLayout: 'pivot' } })).status).toBe(400);
    expect((await call('/api/views/abc', 'anna@corp.example', { method: 'DELETE' })).status).toBe(400);
  });

  it('allows the local-development fallback outside production', async () => {
    const call = await start(false);
    expect(((await (await call('/api/whoami')).json()) as { email: string }).email).toBe('local-dev@localhost');
  });
});
