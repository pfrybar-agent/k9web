import { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { wsUrl } from '../api';
import { useApp } from '../appContext';
import { useViewHost } from '../keys';
import type { ViewSpec } from '../types';
import Frame from '../components/Frame';
import './shell.css';

type Spec = Extract<ViewSpec, { kind: 'shell' }>;

const THEME = {
  background: '#000000',
  foreground: '#d0d0d0',
  cursor: '#00ffff',
  selectionBackground: '#1e90ff66',
};

/**
 * Interactive pod shell. Wire protocol (see server/src/routes/exec.ts): stdin goes out as binary
 * frames, resize as a JSON text frame, output comes back as binary, exit/error as JSON text.
 */
export default function ShellView({ spec }: { spec: Spec }) {
  const app = useApp();
  const host = useViewHost();
  const box = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const [exited, setExited] = useState(false);
  const popRef = useRef(app.pop);
  popRef.current = app.pop;

  useEffect(() => {
    const el = box.current!;
    const term = new Terminal({
      fontFamily: getComputedStyle(document.body).getPropertyValue('--font') || 'monospace',
      fontSize: 13,
      cursorBlink: true,
      theme: THEME,
      scrollback: 5000,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    termRef.current = term;
    const doFit = () => {
      if (el.offsetParent !== null) fit.fit();
    };
    doFit();

    let done = false;
    const enc = new TextEncoder();
    const ws = new WebSocket(
      wsUrl('ws/exec', {
        ctx: app.ctx,
        ns: spec.ns,
        pod: spec.pod,
        container: spec.container,
        cols: term.cols,
        rows: term.rows,
      }),
    );
    ws.binaryType = 'arraybuffer';
    const finish = (msg: string) => {
      if (done) return;
      done = true;
      term.write(`\r\n\x1b[33m${msg}\x1b[0m\r\n\x1b[36mPress any key to return\x1b[0m`);
      setExited(true);
    };

    ws.onmessage = (ev) => {
      if (typeof ev.data !== 'string') return term.write(new Uint8Array(ev.data));
      const m = JSON.parse(ev.data);
      if (m.type === 'exit') finish(m.code ? `[process exited with code ${m.code}]` : '[session closed]');
      else if (m.type === 'error') finish(`[error: ${m.message}]`);
    };
    ws.onclose = () => finish('[connection closed]');
    const sendResize = () =>
      ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
    ws.onopen = sendResize;

    // Reserve a chord with no standard terminal meaning; Escape remains available to vim/readline.
    term.attachCustomKeyEventHandler((event) => {
      if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === 'q') {
        event.preventDefault();
        if (event.type === 'keydown') popRef.current();
        return false;
      }
      return true;
    });

    term.onData((d) => {
      if (done) return popRef.current();
      if (ws.readyState === WebSocket.OPEN) ws.send(enc.encode(d));
    });
    term.onResize(sendResize);
    const ro = new ResizeObserver(doFit);
    ro.observe(el);
    term.focus();

    return () => {
      done = true;
      ro.disconnect();
      ws.close();
      term.dispose();
      termRef.current = null;
    };
  }, [app.ctx, spec.ns, spec.pod, spec.container]);

  useEffect(() => {
    if (host.active) termRef.current?.focus();
  }, [host.active, exited]);

  const title = (
    <>
      <span className="t-kind">Shell</span>(
      <span className="t-ns">
        {spec.ns}/{spec.pod}:{spec.container}
      </span>
      ){' '}
      <button type="button" className="back-hint" onClick={() => app.pop()}>
        [Ctrl+Shift+Q] back
      </button>
    </>
  );

  return (
    <Frame title={title}>
      <div ref={box} className="shell-box" data-capture-keys onClick={() => termRef.current?.focus()} />
    </Frame>
  );
}
