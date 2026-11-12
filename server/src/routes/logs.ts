// Live pod logs over WebSocket.
//
// Client -> server: query string only (ctx, ns, pod, container, previous, timestamps, tailLines,
// sinceSeconds, allContainers, labelSelector, follow).
// Server -> client JSON frames:
//   {type:'lines', lines:string[]}  batched log lines (prefixed `pod:container ` in multi-pod mode)
//   {type:'end', message}           all upstream streams finished
//   {type:'error', message}
import type http from 'node:http';
import { WebSocket } from 'ws';
import { wsRoutes, type Register } from '../app.js';
import { kjson, kstream } from '../kube.js';

const FLUSH_MS = 100;
const RESCAN_MS = 5000;
const MAX_LINE = 64 * 1024;

interface Target {
  pod: string;
  container: string;
}

const podContainers = (p: any, all: boolean): string[] => {
  const names = (p.spec?.containers ?? []).map((c: any) => c.name as string);
  if (!all) return names;
  return [...(p.spec?.initContainers ?? []).map((c: any) => c.name as string), ...names];
};

async function streamLogs(ws: WebSocket, url: URL) {
  const q = url.searchParams;
  const ctx = q.get('ctx') || undefined;
  const ns = q.get('ns') ?? 'default';
  const flag = (k: string) => q.get(k) === 'true' || q.get(k) === '1';
  const selector = q.get('labelSelector') || '';
  const previous = flag('previous');
  const follow = q.has('follow') ? flag('follow') : !previous;
  const multi = !!selector;
  const allContainers = flag('allContainers');

  const params = new URLSearchParams();
  if (follow) params.set('follow', 'true');
  if (previous) params.set('previous', 'true');
  if (flag('timestamps')) params.set('timestamps', 'true');
  const tail = q.get('tailLines');
  if (tail && tail !== '-1') params.set('tailLines', tail);
  const since = q.get('sinceSeconds');
  if (since && Number(since) > 0) params.set('sinceSeconds', since);

  let pending: string[] = [];
  let closed = false;
  const upstreams = new Map<string, http.IncomingMessage>();
  const seen = new Set<string>();
  let active = 0;
  let scanning: NodeJS.Timeout | undefined;

  const send = (o: unknown) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(o));
  const flush = () => {
    if (pending.length) send({ type: 'lines', lines: pending });
    pending = [];
  };
  const flusher = setInterval(flush, FLUSH_MS);

  const shutdown = () => {
    if (closed) return;
    closed = true;
    clearInterval(flusher);
    clearInterval(scanning);
    for (const r of upstreams.values()) r.destroy();
    upstreams.clear();
  };
  ws.on('close', shutdown);
  ws.on('error', shutdown);

  const finishIfIdle = () => {
    if (closed || active > 0 || (follow && multi)) return;
    flush();
    send({ type: 'end', message: previous ? 'End of previous logs' : 'Stream ended' });
  };

  const start = async (t: Target) => {
    const key = `${t.pod}:${t.container}`;
    const prefix = multi ? `${key} ` : allContainers ? `${t.container} ` : '';
    const p = new URLSearchParams(params);
    p.set('container', t.container);
    active++;
    try {
      const res = await kstream(ctx, {
        path: `/api/v1/namespaces/${encodeURIComponent(ns)}/pods/${encodeURIComponent(t.pod)}/log?${p}`,
        accept: '*/*',
      });
      if ((res.statusCode ?? 500) >= 400) {
        let body = '';
        for await (const c of res) body += c;
        let msg = body;
        try {
          msg = JSON.parse(body).message ?? body;
        } catch {}
        if (!multi || !follow) send({ type: 'error', message: `${key}: ${msg}` });
        return;
      }
      if (closed) return res.destroy();
      upstreams.set(key, res);
      res.setEncoding('utf8');
      let partial = '';
      res.on('data', (chunk: string) => {
        partial += chunk;
        const parts = partial.split('\n');
        partial = parts.pop()!;
        if (partial.length > MAX_LINE) {
          parts.push(partial);
          partial = '';
        }
        for (const l of parts) pending.push(prefix + l.replace(/\r$/, ''));
      });
      await new Promise<void>((resolve) => {
        res.on('end', resolve);
        res.on('close', resolve);
        res.on('error', resolve);
      });
      if (partial) pending.push(prefix + partial);
    } catch (e: any) {
      if (!closed) send({ type: 'error', message: `${key}: ${e?.message ?? e}` });
    } finally {
      upstreams.delete(key);
      active--;
      if (multi && follow) seen.delete(key); // container restarted / pod gone: allow rediscovery
      finishIfIdle();
    }
  };

  const scan = async () => {
    try {
      let pods: any[];
      if (multi) {
        const l = await kjson(ctx, {
          path: `/api/v1/namespaces/${encodeURIComponent(ns)}/pods?labelSelector=${encodeURIComponent(selector)}`,
        });
        pods = l.items ?? [];
      } else {
        pods = [
          await kjson(ctx, {
            path: `/api/v1/namespaces/${encodeURIComponent(ns)}/pods/${encodeURIComponent(q.get('pod') ?? '')}`,
          }),
        ];
      }
      for (const p of pods) {
        if (p.status?.phase === 'Pending' && !allContainers && multi) continue;
        let names = podContainers(p, allContainers || multi);
        const only = q.get('container');
        if (!multi && only) names = [only];
        if (multi && only) names = names.filter((n) => n === only);
        // init containers that never started have no logs; skip them in multi-pod mode
        for (const c of names) {
          const key = `${p.metadata.name}:${c}`;
          if (seen.has(key)) continue;
          seen.add(key);
          void start({ pod: p.metadata.name, container: c });
        }
      }
      if (!pods.length && !closed) {
        send({ type: 'error', message: multi ? `no pods match ${selector}` : 'pod not found' });
        if (!follow) send({ type: 'end', message: 'No pods' });
      }
    } catch (e: any) {
      send({ type: 'error', message: e?.message ?? String(e) });
      if (!multi) send({ type: 'end', message: 'Failed' });
    }
  };

  await scan();
  if (multi && follow) scanning = setInterval(scan, RESCAN_MS);
}

const register: Register = () => {
  wsRoutes['/ws/logs'] = (ws, _req, url) => streamLogs(ws, url);
};
export default register;
