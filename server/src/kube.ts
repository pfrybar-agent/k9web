// Kubernetes connectivity: per-context KubeConfig, raw HTTP requests, API discovery.
import * as k8s from '@kubernetes/client-node';
import https from 'node:https';
import http from 'node:http';
import { URL } from 'node:url';

const base = new k8s.KubeConfig();
base.loadFromDefault();

export function contexts() {
  return {
    current: base.getCurrentContext(),
    contexts: base
      .getContexts()
      .map((c) => ({ name: c.name, cluster: c.cluster, user: c.user, namespace: c.namespace })),
  };
}

const configs = new Map<string, k8s.KubeConfig>();
/** KubeConfig bound to the given context ("_" or "" = default context). */
export function kc(ctx?: string): k8s.KubeConfig {
  const name = !ctx || ctx === '_' ? base.getCurrentContext() : ctx;
  let c = configs.get(name);
  if (!c) {
    if (!base.getContextObject(name)) throw new HttpError(404, `unknown context ${name}`);
    c = new k8s.KubeConfig();
    c.loadFromString(base.exportConfig());
    c.setCurrentContext(name);
    configs.set(name, c);
  }
  return c;
}

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public body?: unknown,
  ) {
    super(message);
  }
}

export interface KReq {
  method?: string;
  path: string; // e.g. /api/v1/namespaces/default/pods?limit=10
  accept?: string;
  contentType?: string;
  body?: string | Buffer;
}

/** Raw request to the API server. Returns the IncomingMessage (unconsumed) for streaming use. */
export async function kstream(ctx: string | undefined, r: KReq): Promise<http.IncomingMessage> {
  const config = kc(ctx);
  const cluster = config.getCurrentCluster();
  if (!cluster) throw new HttpError(500, 'no cluster for context');
  const url = new URL(cluster.server.replace(/\/$/, '') + r.path);
  const opts: https.RequestOptions = {
    method: r.method ?? 'GET',
    protocol: url.protocol,
    hostname: url.hostname,
    port: url.port,
    path: url.pathname + url.search,
    headers: {
      Accept: r.accept ?? 'application/json',
      ...(r.contentType ? { 'Content-Type': r.contentType } : {}),
    },
  };
  await config.applyToHTTPSOptions(opts);
  const mod = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = mod.request(opts, resolve);
    req.on('error', reject);
    if (r.body) req.write(r.body);
    req.end();
  });
}

/** Raw request, buffered. Throws HttpError on non-2xx with the k8s Status message. */
export async function kraw(
  ctx: string | undefined,
  r: KReq,
): Promise<{ status: number; text: string; contentType: string }> {
  const res = await kstream(ctx, r);
  const chunks: Buffer[] = [];
  for await (const c of res) chunks.push(c as Buffer);
  const text = Buffer.concat(chunks).toString('utf8');
  const status = res.statusCode ?? 500;
  if (status >= 400) {
    let msg = text;
    try {
      msg = JSON.parse(text).message ?? text;
    } catch {}
    throw new HttpError(status, msg);
  }
  return { status, text, contentType: String(res.headers['content-type'] ?? '') };
}

export async function kjson<T = any>(ctx: string | undefined, r: KReq): Promise<T> {
  const { text } = await kraw(ctx, r);
  return JSON.parse(text);
}

// ---------- Discovery ----------

export interface ApiResource {
  name: string; // plural, e.g. "deployments"
  singular: string;
  kind: string;
  group: string; // "" for core
  version: string;
  gvr: string; // "apps/v1/deployments" or "v1/pods"
  namespaced: boolean;
  shortNames: string[];
  verbs: string[];
}

const discoCache = new Map<string, { at: number; data: ApiResource[] }>();

export async function discover(ctx: string | undefined, force = false): Promise<ApiResource[]> {
  const key = ctx || '_';
  const hit = discoCache.get(key);
  if (hit && !force && Date.now() - hit.at < 5 * 60_000) return hit.data;

  const out: ApiResource[] = [];
  const add = (group: string, version: string, list: any) => {
    for (const r of list.resources ?? []) {
      if (r.name.includes('/')) continue; // subresources
      out.push({
        name: r.name,
        singular: r.singularName || r.kind.toLowerCase(),
        kind: r.kind,
        group,
        version,
        gvr: group ? `${group}/${version}/${r.name}` : `${version}/${r.name}`,
        namespaced: r.namespaced,
        shortNames: r.shortNames ?? [],
        verbs: r.verbs ?? [],
      });
    }
  };
  add('', 'v1', await kjson(ctx, { path: '/api/v1' }));
  const groups = await kjson(ctx, { path: '/apis' });
  await Promise.all(
    (groups.groups ?? []).map(async (g: any) => {
      const v = g.preferredVersion?.version ?? g.versions?.[0]?.version;
      try {
        add(g.name, v, await kjson(ctx, { path: `/apis/${g.name}/${v}` }));
      } catch {
        /* unavailable aggregated API (e.g. metrics not ready) */
      }
    }),
  );
  // Prefer core/apps etc. over duplicates (events.k8s.io events vs v1 events): keep first occurrence per kind+name
  out.sort((a, b) => groupRank(a.group) - groupRank(b.group));
  discoCache.set(key, { at: Date.now(), data: out });
  return out;
}

function groupRank(g: string) {
  if (g === '') return 0;
  if (!g.includes('.')) return 1; // apps, batch, autoscaling, policy
  if (g.endsWith('.k8s.io')) return 2;
  return 3;
}

/** Build API path for a gvr string, optional namespace and name. */
export function resourcePath(gvr: string, ns?: string, name?: string, sub?: string) {
  const parts = gvr.split('/');
  const resource = parts.pop()!;
  const gv = parts.join('/');
  let p = parts.length === 1 ? `/api/${gv}` : `/apis/${gv}`;
  if (ns) p += `/namespaces/${encodeURIComponent(ns)}`;
  p += `/${resource}`;
  if (name) p += `/${encodeURIComponent(name)}`;
  if (sub) p += `/${sub}`;
  return p;
}
