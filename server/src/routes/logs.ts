// Live pod logs. All upstream reads carry timestamps, including when the UI hides them:
// timestamps and occurrence counts let interrupted streams resume without replaying a boundary.
import type http from 'node:http';
import { WebSocket } from 'ws';
import { wsRoutes, type Register } from '../app.js';
import { kjson, kstream } from '../kube.js';
import { defaultContainer, podContainers } from '../containers.js';

const FLUSH_MS = 100;
const RESCAN_MS = 5000;
const MAX_LINE = 64 * 1024;
const STAMP = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z) ?(.*)$/;

// Compare nanoseconds without Date's millisecond truncation.
const stampOrder = (s: string) => s.replace(/(?:\.(\d+))?Z$/, (_, fraction = '') => `.${fraction.padEnd(9, '0')}Z`);

interface ContainerStream {
  identity: string;
  active: boolean;
  finished: boolean;
  lastTime?: string;
  boundary: Map<string, number>;
}

interface Target {
  pod: string;
  container: string;
  key: string;
  prefix: string;
  running: boolean;
  stream: ContainerStream;
}

async function streamLogs(ws: WebSocket, url: URL) {
  const q = url.searchParams;
  const ctx = q.get('ctx') || undefined;
  const ns = q.get('ns') ?? 'default';
  const flag = (k: string) => q.get(k) === 'true' || q.get(k) === '1';
  const selector = q.get('labelSelector') || '';
  const previous = flag('previous');
  const head = flag('head');
  const follow = !head && (q.has('follow') ? flag('follow') : !previous);
  const multi = !!selector;
  const allContainers = flag('allContainers');

  const params = new URLSearchParams({ timestamps: 'true' });
  if (previous) params.set('previous', 'true');
  if (head) {
    // k9s LogOptions.ToPodLogOptions: first 5000 bytes, no tail/since/follow.
    params.set('limitBytes', '5000');
  } else {
    if (follow) params.set('follow', 'true');
    const tail = q.get('tailLines');
    if (tail && tail !== '-1') params.set('tailLines', tail);
    const since = q.get('sinceSeconds');
    if (since && Number(since) > 0) params.set('sinceSeconds', since);
    if (q.get('sinceTime')) {
      params.delete('tailLines');
      params.delete('sinceSeconds');
      params.set('sinceTime', q.get('sinceTime')!);
    }
  }

  let pending: string[] = [];
  let closed = false;
  const upstreams = new Map<string, http.IncomingMessage>();
  const streams = new Map<string, ContainerStream>();
  let active = 0;
  let scanBusy = false;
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
    if (closed || scanBusy || active > 0 || follow) return;
    flush();
    send({ type: 'end', message: previous ? 'End of previous logs' : head ? 'End of log head' : 'Stream ended' });
  };

  const start = async (t: Target) => {
    const state = t.stream;
    const upstreamKey = `${t.key}/${state.identity}`;
    const p = new URLSearchParams(params);
    p.set('container', t.container);
    if (!t.running) p.delete('follow');
    if (state.lastTime && !head) {
      p.delete('tailLines');
      p.delete('sinceSeconds');
      p.set('sinceTime', state.lastTime);
    }
    const resumeTime = state.lastTime;
    const replayed = new Map(state.boundary);
    const deliver = (raw: string) => {
      if (closed) return;
      const line = raw.replace(/\r$/, '');
      const match = STAMP.exec(line);
      if (match) {
        const [, stamp, message] = match;
        if (resumeTime) {
          const order = stampOrder(stamp).localeCompare(stampOrder(resumeTime));
          if (order < 0) return;
          if (order === 0 && (replayed.get(message) ?? 0) > 0) {
            replayed.set(message, replayed.get(message)! - 1);
            return;
          }
        }
        if (!state.lastTime || stampOrder(stamp) > stampOrder(state.lastTime)) {
          state.lastTime = stamp;
          state.boundary.clear();
        }
        if (stampOrder(stamp) === stampOrder(state.lastTime!)) {
          state.boundary.set(message, (state.boundary.get(message) ?? 0) + 1);
        }
        pending.push(t.prefix + (flag('timestamps') ? line : message));
      } else {
        pending.push(t.prefix + line);
      }
    };

    state.active = true;
    active++;
    try {
      const res = await kstream(ctx, {
        path: `/api/v1/namespaces/${encodeURIComponent(ns)}/pods/${encodeURIComponent(t.pod)}/log?${p}`,
        accept: '*/*',
      });
      if (closed) {
        res.destroy();
        return;
      }
      if ((res.statusCode ?? 500) >= 400) {
        let body = '';
        for await (const c of res) body += c;
        let msg = body;
        try {
          msg = JSON.parse(body).message ?? body;
        } catch {}
        if (!multi || !follow) send({ type: 'error', message: `${t.pod}:${t.container}: ${msg}` });
        // Only a running container can recover from a transient log-read failure.
        state.finished = !t.running;
        return;
      }
      upstreams.set(upstreamKey, res);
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
        for (const line of parts) deliver(line);
      });
      const cleanEnd = await new Promise<boolean>((resolve) => {
        res.on('end', () => resolve(true));
        res.on('close', () => resolve(res.complete));
        res.on('error', () => resolve(false));
      });
      if (partial && cleanEnd) deliver(partial);
      // A clean EOF is final for this identity, even if the last status still says Running.
      // Unexpected disconnects may retry with sinceTime and the inclusive boundary dedup above.
      state.finished = cleanEnd || !t.running;
    } catch (e: any) {
      state.finished = !t.running;
      if (!closed) send({ type: 'error', message: `${t.pod}:${t.container}: ${e?.message ?? e}` });
    } finally {
      upstreams.delete(upstreamKey);
      state.active = false;
      active--;
      finishIfIdle();
    }
  };

  const scan = async () => {
    if (closed || scanBusy) return;
    scanBusy = true;
    try {
      let pods: any[];
      if (multi) {
        const list = await kjson(ctx, {
          path: `/api/v1/namespaces/${encodeURIComponent(ns)}/pods?labelSelector=${encodeURIComponent(selector)}`,
        });
        pods = list.items ?? [];
      } else {
        pods = [
          await kjson(ctx, {
            path: `/api/v1/namespaces/${encodeURIComponent(ns)}/pods/${encodeURIComponent(q.get('pod') ?? '')}`,
          }),
        ];
      }
      if (closed) return;
      for (const pod of pods) {
        let containers = podContainers(pod);
        const only = q.get('container') || (!multi && !allContainers ? defaultContainer(pod) : undefined);
        if (only) containers = containers.filter((c) => c.name === only);
        for (const c of containers) {
          const running = !!c.status?.state?.running;
          // Waiting/unstarted containers have nothing to read. Terminated containers are read once.
          if (!running && !c.status?.state?.terminated && !previous) continue;
          const key = `${pod.metadata.uid ?? pod.metadata.name}/${c.name}`;
          const identity = `${c.status?.containerID ?? ''}/${c.status?.restartCount ?? 0}`;
          let state = streams.get(key);
          if (!state || state.identity !== identity) {
            if (state?.active) upstreams.get(`${key}/${state.identity}`)?.destroy();
            state = { identity, active: false, finished: false, boundary: new Map() };
            streams.set(key, state);
          }
          if (state.active || state.finished) continue;
          void start({
            pod: pod.metadata.name,
            container: c.name,
            key,
            running,
            prefix: multi ? `${pod.metadata.name}:${c.name} ` : containers.length > 1 ? `${c.name} ` : '',
            stream: state,
          });
        }
      }
      if (!pods.length && !closed)
        send({ type: 'error', message: multi ? `no pods match ${selector}` : 'pod not found' });
    } catch (e: any) {
      if (!closed) send({ type: 'error', message: e?.message ?? String(e) });
    } finally {
      scanBusy = false;
      finishIfIdle();
    }
  };

  await scan();
  if (follow && !closed) scanning = setInterval(() => void scan(), RESCAN_MS);
}

const register: Register = () => {
  wsRoutes['/ws/logs'] = (ws, _req, url) => streamLogs(ws, url);
};
export default register;
