// HTTP / WebSocket helpers. All URLs are relative to the document so the app
// works behind a reverse proxy mounted at any sub-path.
import type { ApiResource } from './types';

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export function apiUrl(path: string): string {
  return new URL(path.replace(/^\//, ''), document.baseURI).toString();
}

/** WebSocket URL for e.g. wsUrl('ws/logs', {ctx, ns, pod}). */
export function wsUrl(path: string, params: Record<string, string | number | boolean | undefined> = {}): string {
  const u = new URL(path.replace(/^\//, ''), document.baseURI);
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') u.searchParams.set(k, String(v));
  return u.toString();
}

export async function api<T = any>(
  path: string,
  opts: { method?: string; body?: unknown; contentType?: string; accept?: string; signal?: AbortSignal } = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  let body: BodyInit | undefined;
  if (opts.body !== undefined) {
    if (typeof opts.body === 'string') {
      body = opts.body;
      headers['Content-Type'] = opts.contentType ?? 'text/plain';
    } else {
      body = JSON.stringify(opts.body);
      headers['Content-Type'] = opts.contentType ?? 'application/json';
    }
  }
  if (opts.accept) headers['Accept'] = opts.accept;
  const res = await fetch(apiUrl(path), { method: opts.method ?? 'GET', headers, body, signal: opts.signal });
  const text = await res.text();
  if (!res.ok) {
    let msg = text;
    try {
      const j = JSON.parse(text);
      msg = j.error ?? j.message ?? text;
    } catch {}
    throw new ApiError(res.status, msg || res.statusText);
  }
  const ct = res.headers.get('content-type') ?? '';
  return (ct.includes('json') && text ? JSON.parse(text) : text) as T;
}

/** Path to a k8s API object through the raw passthrough: k8sPath(ctx, gvr, ns, name, sub). */
export function k8sPath(ctx: string, gvr: string, ns?: string, name?: string, sub?: string): string {
  const parts = gvr.split('/');
  const resource = parts.pop()!;
  const gv = parts.join('/');
  let p = `api/c/${encodeURIComponent(ctx)}/k8s` + (parts.length === 1 ? `/api/${gv}` : `/apis/${gv}`);
  if (ns && ns !== 'all') p += `/namespaces/${encodeURIComponent(ns)}`;
  p += `/${resource}`;
  if (name) p += `/${encodeURIComponent(name)}`;
  if (sub) p += `/${sub}`;
  return p;
}

export function resolveAlias(resources: ApiResource[], alias: string): ApiResource | undefined {
  const a = alias.toLowerCase().trim();
  if (!a) return undefined;
  const builtin: Record<string, string> = {
    ns: 'v1/namespaces',
    po: 'v1/pods',
    svc: 'v1/services',
    deploy: 'apps/v1/deployments',
    dp: 'apps/v1/deployments',
    sts: 'apps/v1/statefulsets',
    ds: 'apps/v1/daemonsets',
    rs: 'apps/v1/replicasets',
    cm: 'v1/configmaps',
    sec: 'v1/secrets',
    secret: 'v1/secrets',
    ev: 'v1/events',
    no: 'v1/nodes',
    node: 'v1/nodes',
    job: 'batch/v1/jobs',
    cj: 'batch/v1/cronjobs',
    ing: 'networking.k8s.io/v1/ingresses',
    pvc: 'v1/persistentvolumeclaims',
    pv: 'v1/persistentvolumes',
    sa: 'v1/serviceaccounts',
    crd: 'apiextensions.k8s.io/v1/customresourcedefinitions',
    crds: 'apiextensions.k8s.io/v1/customresourcedefinitions',
    ep: 'v1/endpoints',
    hpa: 'autoscaling/v2/horizontalpodautoscalers',
  };
  if (builtin[a]) {
    const r =
      resources.find((r) => r.gvr === builtin[a]) ?? resources.find((r) => r.name === builtin[a].split('/').pop());
    if (r) return r;
  }
  // fully qualified: deployments.apps / gvr form
  const exact = resources.find((r) => r.gvr === a || `${r.name}.${r.group}` === a || `${r.singular}.${r.group}` === a);
  if (exact) return exact;
  return (
    resources.find((r) => r.name === a) ??
    resources.find((r) => r.singular === a) ??
    resources.find((r) => r.shortNames.includes(a)) ??
    resources.find((r) => r.kind.toLowerCase() === a)
  );
}

/** Human age from an ISO timestamp, k9s/kubectl style (3d4h, 5m, 12s). */
export function age(ts?: string): string {
  if (!ts) return 'n/a';
  let s = Math.max(0, Math.floor((Date.now() - new Date(ts).getTime()) / 1000));
  if (s < 120) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 10) return `${m}m${s % 60}s`;
  if (m < 180) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h${m % 60 ? (m % 60) + 'm' : ''}`;
  const d = Math.floor(h / 24);
  if (d < 8) return `${d}d${h % 24 ? (h % 24) + 'h' : ''}`;
  if (d < 365 * 2) return `${d}d`;
  return `${Math.floor(d / 365)}y${d % 365}d`;
}
