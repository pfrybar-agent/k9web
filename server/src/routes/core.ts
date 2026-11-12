// Core API: contexts, cluster info, discovery, generic Table listing, raw passthrough.
import express from 'express';
import type { Register } from '../app.js';
import { wrap, ctxOf } from '../app.js';
import { contexts, discover, kjson, kraw, kc, resourcePath } from '../kube.js';

const TABLE_ACCEPT = 'application/json;as=Table;v=v1;g=meta.k8s.io,application/json';

export function parseCpu(q?: string): number {
  // -> millicores
  if (!q) return 0;
  const n = parseFloat(q);
  if (q.endsWith('n')) return n / 1e6;
  if (q.endsWith('u')) return n / 1e3;
  if (q.endsWith('m')) return n;
  return n * 1000;
}
export function parseMem(q?: string): number {
  // -> bytes
  if (!q) return 0;
  const m = /^([0-9.e+-]+)([a-zA-Z]*)$/.exec(q);
  if (!m) return 0;
  const n = parseFloat(m[1]);
  const mult: Record<string, number> = {
    '': 1,
    k: 1e3,
    M: 1e6,
    G: 1e9,
    T: 1e12,
    Ki: 1024,
    Mi: 1024 ** 2,
    Gi: 1024 ** 3,
    Ti: 1024 ** 4,
    m: 1e-3,
  };
  return n * (mult[m[2]] ?? 1);
}

/** Missing nodes or usage values must not turn into an artificially low percentage. */
export function completeNodeUtilization(nodes: any[], metrics: any[]): { cpu: number | null; mem: number | null } {
  const byName = new Map(metrics.map((metric) => [metric.metadata?.name, metric]));
  const complete =
    nodes.length > 0 &&
    nodes.every((node) => {
      const usage = byName.get(node.metadata?.name)?.usage;
      return usage?.cpu !== undefined && usage?.memory !== undefined;
    });
  if (!complete) return { cpu: null, mem: null };
  const capacityCpu = nodes.reduce((sum, node) => sum + parseCpu(node.status?.allocatable?.cpu), 0);
  const capacityMem = nodes.reduce((sum, node) => sum + parseMem(node.status?.allocatable?.memory), 0);
  const usedCpu = nodes.reduce((sum, node) => sum + parseCpu(byName.get(node.metadata.name).usage.cpu), 0);
  const usedMem = nodes.reduce((sum, node) => sum + parseMem(byName.get(node.metadata.name).usage.memory), 0);
  return {
    cpu: capacityCpu ? Math.round((usedCpu / capacityCpu) * 100) : null,
    mem: capacityMem ? Math.round((usedMem / capacityMem) * 100) : null,
  };
}

async function tryMetrics(ctx: string | undefined, kind: 'pods' | 'nodes', ns?: string) {
  try {
    const p = kind === 'nodes' ? '/apis/metrics.k8s.io/v1beta1/nodes' : resourcePath('metrics.k8s.io/v1beta1/pods', ns);
    return (await kjson(ctx, { path: p })).items as any[];
  } catch {
    return null;
  }
}

function stripObject(o: any) {
  if (o?.metadata) delete o.metadata.managedFields;
  return o;
}

const register: Register = (app) => {
  app.get('/api/contexts', (_req, res) => res.json(contexts()));

  app.get(
    '/api/c/:ctx/info',
    wrap(async (req, res) => {
      const ctx = ctxOf(req);
      const config = kc(ctx);
      const cur = config.getContextObject(config.getCurrentContext());
      const version = await kjson(ctx, { path: '/version' }).catch(() => null);
      let cpu: number | null = null;
      let mem: number | null = null;
      const nm = await tryMetrics(ctx, 'nodes');
      if (nm) {
        const nodes = (await kjson(ctx, { path: '/api/v1/nodes' }).catch(() => ({ items: [] }))).items as any[];
        ({ cpu, mem } = completeNodeUtilization(nodes, nm));
      }
      res.json({
        context: config.getCurrentContext(),
        cluster: cur?.cluster,
        user: cur?.user,
        namespace: cur?.namespace ?? 'default',
        k8sVersion: version?.gitVersion ?? 'n/a',
        cpu,
        mem,
      });
    }),
  );

  app.get(
    '/api/c/:ctx/resources',
    wrap(async (req, res) => res.json(await discover(ctxOf(req), req.query.refresh === '1'))),
  );

  /**
   * Generic Table listing.
   * ?gvr=apps/v1/deployments&ns=default (omit ns or ns=all for all namespaces)
   * &labelSelector=..&fieldSelector=..
   */
  app.get(
    '/api/c/:ctx/table',
    wrap(async (req, res) => {
      const ctx = ctxOf(req);
      const gvr = String(req.query.gvr ?? '');
      let ns = req.query.ns ? String(req.query.ns) : undefined;
      if (ns === 'all') ns = undefined;
      const res0 = (await discover(ctx)).find((r) => r.gvr === gvr);
      if (res0 && !res0.namespaced) ns = undefined;
      const q = new URLSearchParams({ includeObject: 'Object' });
      if (req.query.labelSelector) q.set('labelSelector', String(req.query.labelSelector));
      if (req.query.fieldSelector) q.set('fieldSelector', String(req.query.fieldSelector));
      const table = await kjson(ctx, { path: `${resourcePath(gvr, ns)}?${q}`, accept: TABLE_ACCEPT });

      let columns: { name: string; type: string; format?: string; priority: number; description?: string }[];
      let rows: { cells: any[]; object: any }[];
      if (table.kind === 'Table') {
        columns = table.columnDefinitions.map((c: any) => ({
          name: c.name,
          type: c.type,
          format: c.format,
          priority: c.priority ?? 0,
          description: c.description,
        }));
        rows = (table.rows ?? []).map((r: any) => ({ cells: r.cells, object: stripObject(r.object) }));
      } else {
        // Server doesn't support Table for this resource: synthesize Name/Age.
        columns = [
          { name: 'Name', type: 'string', format: 'name', priority: 0 },
          { name: 'Created At', type: 'date', priority: 0 },
        ];
        rows = (table.items ?? []).map((o: any) => ({
          cells: [o.metadata?.name, o.metadata?.creationTimestamp],
          object: stripObject(o),
        }));
      }

      // Metrics enrichment (pods/nodes), inserted before the Age column.
      if (gvr === 'v1/pods' || gvr === 'v1/nodes') {
        const m = await tryMetrics(ctx, gvr === 'v1/pods' ? 'pods' : 'nodes', ns);
        if (m) {
          const byKey = new Map(m.map((x) => [`${x.metadata.namespace ?? ''}/${x.metadata.name}`, x]));
          const ageIdx = columns.findIndex((c) => c.name === 'Age');
          const at = ageIdx >= 0 ? ageIdx : columns.length;
          const extra =
            gvr === 'v1/pods' ? ['CPU', 'MEM', '%CPU/R', '%MEM/R', '%CPU/L', '%MEM/L'] : ['CPU', '%CPU', 'MEM', '%MEM'];
          columns.splice(at, 0, ...extra.map((name) => ({ name, type: 'string', priority: 0 })));
          for (const r of rows) {
            const md = r.object?.metadata ?? {};
            const mx = byKey.get(`${md.namespace ?? ''}/${md.name}`);
            let vals: string[];
            if (!mx) vals = extra.map(() => 'n/a');
            else if (gvr === 'v1/pods') {
              const cpu = (mx.containers ?? []).reduce((s: number, c: any) => s + parseCpu(c.usage?.cpu), 0);
              const mem = (mx.containers ?? []).reduce((s: number, c: any) => s + parseMem(c.usage?.memory), 0);
              const sum = (k: 'requests' | 'limits', f: 'cpu' | 'memory') =>
                (r.object?.spec?.containers ?? []).reduce(
                  (s: number, c: any) => s + (f === 'cpu' ? parseCpu : parseMem)(c.resources?.[k]?.[f]),
                  0,
                );
              const pct = (u: number, d: number) => (d ? String(Math.round((u / d) * 100)) : 'n/a');
              vals = [
                String(Math.round(cpu)),
                String(Math.round(mem / 1024 ** 2)),
                pct(cpu, sum('requests', 'cpu')),
                pct(mem, sum('requests', 'memory')),
                pct(cpu, sum('limits', 'cpu')),
                pct(mem, sum('limits', 'memory')),
              ];
            } else {
              const cpu = parseCpu(mx.usage?.cpu);
              const mem = parseMem(mx.usage?.memory);
              const aCpu = parseCpu(r.object?.status?.allocatable?.cpu);
              const aMem = parseMem(r.object?.status?.allocatable?.memory);
              vals = [
                String(Math.round(cpu)),
                aCpu ? String(Math.round((cpu / aCpu) * 100)) : 'n/a',
                String(Math.round(mem / 1024 ** 2)),
                aMem ? String(Math.round((mem / aMem) * 100)) : 'n/a',
              ];
            }
            r.cells.splice(at, 0, ...vals);
          }
        }
      }

      res.json({ columns, rows, resourceVersion: table.metadata?.resourceVersion });
    }),
  );

  /** Raw passthrough to the API server: /api/c/:ctx/k8s/<api path>. Body forwarded as-is. */
  app.all(
    /^\/api\/c\/([^/]+)\/k8s(\/.*)$/,
    express.text({ type: '*/*', limit: '20mb' }),
    wrap(async (req, res) => {
      const ctxName = String((req.params as any)[0]);
      const ctx = ctxName === '_' ? undefined : ctxName;
      const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
      const r = await kraw(ctx, {
        method: req.method,
        path: String((req.params as any)[1]) + qs,
        accept: req.get('accept') ?? 'application/json',
        contentType: req.get('content-type') ?? undefined,
        body: typeof req.body === 'string' && req.body.length ? req.body : undefined,
      });
      res
        .status(r.status)
        .type(r.contentType || 'application/json')
        .send(r.text);
    }),
  );
};

export default register;
