// Interactive pod shell over WebSocket, bridging xterm.js <-> kubernetes exec (tty).
//
// Protocol:
//   client -> server  text frame starting with '{' and parsing to {type:'resize',cols,rows}: control frame
//                     any other text/binary frame: raw stdin bytes
//   server -> client  binary frames: raw terminal output
//                     text frames: JSON {type:'exit', code, message?} | {type:'error', message}
import { PassThrough } from 'node:stream';
import * as k8s from '@kubernetes/client-node';
import { WebSocket } from 'ws';
import { wsRoutes, type Register } from '../app.js';
import { kc, kjson } from '../kube.js';
import { defaultContainer, shellContainers } from '../containers.js';

const DEFAULT_CMD = ['sh', '-c', 'command -v bash >/dev/null && exec bash || exec sh'];

/** Writable stdout that also reports terminal dimensions so client-node sends resize frames. */
class TtyOut extends PassThrough {
  columns = 80;
  rows = 24;
  resize(cols: number, rows: number) {
    this.columns = cols;
    this.rows = rows;
    this.emit('resize');
  }
}

async function shell(ws: WebSocket, url: URL) {
  const q = url.searchParams;
  const ns = q.get('ns') ?? 'default';
  const pod = q.get('pod') ?? '';
  let container = q.get('container') ?? '';
  const cmd = q.get('cmd')?.trim();
  const command = cmd ? ['sh', '-c', cmd] : DEFAULT_CMD;
  const send = (o: unknown) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(o));

  const stdin = new PassThrough();
  const stdout = new TtyOut();
  stdout.columns = Number(q.get('cols')) || 80;
  stdout.rows = Number(q.get('rows')) || 24;
  stdout.on('data', (d: Buffer) => ws.readyState === WebSocket.OPEN && ws.send(d, { binary: true }));

  let upstream: Awaited<ReturnType<k8s.Exec['exec']>> | undefined;
  let exited = false;
  const finish = (code: number, message?: string) => {
    if (exited) return;
    exited = true;
    send({ type: 'exit', code, message });
    ws.close();
  };

  ws.on('message', (data, isBinary) => {
    const buf = Buffer.isBuffer(data) ? data : Buffer.concat(Array.isArray(data) ? data : [Buffer.from(data)]);
    if (!isBinary && buf[0] === 0x7b) {
      try {
        const m = JSON.parse(buf.toString('utf8'));
        if (m?.type === 'resize') {
          stdout.resize(Math.max(1, m.cols | 0), Math.max(1, m.rows | 0));
          return;
        }
      } catch {
        /* not a control frame: fall through to stdin */
      }
    }
    stdin.write(buf);
  });
  const cleanup = () => {
    stdin.end();
    try {
      upstream?.close();
    } catch {}
  };
  ws.on('close', cleanup);
  ws.on('error', cleanup);

  try {
    if (!container) {
      const object = await kjson(q.get('ctx') || undefined, {
        path: `/api/v1/namespaces/${encodeURIComponent(ns)}/pods/${encodeURIComponent(pod)}`,
      });
      const choices = shellContainers(object);
      container = defaultContainer(object) ?? (choices.length === 1 ? choices[0].name : '');
      if (!container) throw new Error('Select a container before opening a shell');
    }
    if (ws.readyState !== WebSocket.OPEN) return;
    upstream = await new k8s.Exec(kc(q.get('ctx') || undefined)).exec(
      ns,
      pod,
      container,
      command,
      stdout,
      stdout,
      stdin,
      true,
      (status) => {
        if (status.status === 'Success') return finish(0);
        const m = /exit code (\d+)/.exec(status.message ?? '');
        finish(m ? Number(m[1]) : 1, status.message);
      },
    );
    upstream.on('close', () => finish(0));
    upstream.on('error', (e: Error) => finish(1, e.message));
    if (ws.readyState !== WebSocket.OPEN) cleanup();
  } catch (e: any) {
    send({ type: 'error', message: e?.message ?? String(e) });
    ws.close();
  }
}

const register: Register = () => {
  wsRoutes['/ws/exec'] = (ws, _req, url) => shell(ws, url);
};
export default register;
