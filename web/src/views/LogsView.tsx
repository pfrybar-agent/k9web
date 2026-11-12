import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { wsUrl } from '../api';
import { useApp } from '../appContext';
import { useViewHost, useViewKeys } from '../keys';
import type { Binding, ViewSpec } from '../types';
import Frame from '../components/Frame';
import { copyText } from '../components/TextPane';
import './logs.css';

type Spec = Extract<ViewSpec, { kind: 'logs' }>;

interface Line {
  id: number;
  prefix: string;
  ts: string;
  text: string;
  err?: boolean;
  marker?: boolean;
}

const MAX_LINES = 5000;
const PREFIX_COLORS = ['#00ffff', '#ff00ff', '#98fb98', '#ffa500', '#add8e6', '#ffd700', '#ff7f50', '#da70d6'];
// Streams are always requested with timestamps; the toggle only changes what is displayed.
const LINE_RE = /^(?:(\S+) )?(\d{4}-\d\d-\d\dT[\d:.]+Z) ?(.*)$/;

const RANGES: { key: string; label: string; since?: number; head?: boolean }[] = [
  { key: '0', label: 'tail' },
  { key: '1', label: 'head', head: true },
  { key: '2', label: '1m', since: 60 },
  { key: '3', label: '5m', since: 300 },
  { key: '4', label: '15m', since: 900 },
  { key: '5', label: '30m', since: 1800 },
  { key: '6', label: '1h', since: 3600 },
];

const hash = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

type Conn = 'connecting' | 'live' | 'ended' | 'retry';

export default function LogsView({ spec }: { spec: Spec }) {
  const app = useApp();
  const host = useViewHost();
  const multi = !!spec.labelSelector;

  const [lines, setLines] = useState<Line[]>([]);
  const [conn, setConn] = useState<Conn>('connecting');
  const [note, setNote] = useState('');
  const [autoscroll, setAutoscroll] = useState(true);
  const [timestamps, setTimestamps] = useState(false);
  const [wrap, setWrap] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [columnLock, setColumnLock] = useState(false);
  const [previous, setPrevious] = useState(!!spec.previous);
  const [range, setRange] = useState(0);
  const [session, setSession] = useState(0); // bump to reconnect
  const scroller = useRef<HTMLDivElement>(null);
  const nextId = useRef(0);
  const delivered = useRef<string[]>([]);
  const cursors = useRef(new Map<string, string>());

  useEffect(() => {
    if (!host.active || !fullscreen) return;
    document.body.classList.add('logs-fullscreen');
    return () => document.body.classList.remove('logs-fullscreen');
  }, [host.active, fullscreen]);

  const clear = useCallback(() => setLines([]), []);

  // ---------- stream ----------
  useEffect(() => {
    const r = RANGES[range];
    let ws: WebSocket | null = null;
    let stopped = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let gotEnd = false;

    const open = (resume: boolean) => {
      gotEnd = false;
      setConn(resume ? 'retry' : 'connecting');
      const sinceTime = resume ? [...cursors.current.values()].sort()[0] : undefined;
      // A transport reconnect may repeat the inclusive timestamp boundary. Preserve counts so
      // genuinely repeated messages with the same timestamp are not discarded within a stream.
      const replayed = new Map<string, number>();
      if (resume) for (const raw of delivered.current) replayed.set(raw, (replayed.get(raw) ?? 0) + 1);
      ws = new WebSocket(
        wsUrl('ws/logs', {
          ctx: app.ctx,
          ns: spec.ns,
          pod: spec.pod,
          container: spec.container,
          previous,
          timestamps: true,
          allContainers: spec.allContainers,
          labelSelector: spec.labelSelector,
          head: r.head,
          follow: !r.head && !previous,
          tailLines: resume || r.head || r.since ? undefined : multi ? 50 : 100,
          sinceSeconds: resume || r.head ? undefined : r.since,
          sinceTime,
        }),
      );
      ws.onopen = () => setConn('live');
      ws.onmessage = (ev) => {
        const m = JSON.parse(ev.data);
        if (m.type === 'lines') {
          const fresh = (m.lines as string[]).filter((raw) => {
            const repeats = replayed.get(raw) ?? 0;
            if (!repeats) return true;
            replayed.set(raw, repeats - 1);
            return false;
          });
          delivered.current = [...delivered.current, ...fresh].slice(-MAX_LINES);
          const add: Line[] = fresh.map((raw: string): Line => {
            const p = LINE_RE.exec(raw);
            if (p) cursors.current.set(p[1] ?? '', p[2]);
            return p
              ? { id: nextId.current++, prefix: p[1] ? p[1] + ' ' : '', ts: p[2], text: p[3] }
              : { id: nextId.current++, prefix: '', ts: '', text: raw };
          });
          setLines((l) => {
            const n = l.length + add.length > MAX_LINES ? [...l, ...add].slice(-MAX_LINES) : [...l, ...add];
            return n;
          });
        } else if (m.type === 'error') {
          setLines((l) =>
            [...l, { id: nextId.current++, prefix: '', ts: '', text: m.message, err: true }].slice(-MAX_LINES),
          );
        } else if (m.type === 'end') {
          gotEnd = true;
          setNote(m.message ?? 'Stream ended');
          setConn('ended');
        }
      };
      ws.onclose = () => {
        if (stopped || gotEnd) return;
        setConn('retry');
        retry = setTimeout(() => open(true), 2000);
      };
    };

    setLines([]);
    setNote('');
    delivered.current = [];
    cursors.current.clear();
    open(false);
    return () => {
      stopped = true;
      clearTimeout(retry);
      ws?.close();
    };
  }, [
    app.ctx,
    spec.ns,
    spec.pod,
    spec.container,
    spec.allContainers,
    spec.labelSelector,
    multi,
    previous,
    range,
    session,
  ]);

  // ---------- filter ----------
  const re = useMemo(() => {
    if (!host.filter) return null;
    try {
      return new RegExp(host.filter, 'gi');
    } catch {
      return new RegExp(escapeRe(host.filter), 'gi');
    }
  }, [host.filter]);

  const shown = useMemo(() => {
    if (!re) return lines;
    return lines.filter((l) => {
      re.lastIndex = 0;
      return l.marker || re.test(l.prefix + l.text);
    });
  }, [lines, re]);

  // ---------- scrolling ----------
  useEffect(() => {
    if (autoscroll && scroller.current) {
      scroller.current.scrollTop = scroller.current.scrollHeight;
      if (!columnLock) scroller.current.scrollLeft = 0;
    }
  }, [shown, autoscroll, wrap, conn, columnLock]);

  const scrollBy = (dy: number) => scroller.current?.scrollBy({ top: dy });
  const page = () => (scroller.current?.clientHeight ?? 400) - 40;
  const manual = (fn: () => void) => () => {
    setAutoscroll(false);
    fn();
  };

  const text = (l: Line) => (timestamps && l.ts ? `${l.prefix}${l.ts} ${l.text}` : `${l.prefix}${l.text}`);
  const copy = () => {
    void copyText(shown.map(text).join('\n'), scroller.current, app.flash);
  };
  const save = () => {
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `${spec.ns}-${spec.pod}-${spec.container ?? 'all'}-${timestamp}.log`.replace(
      /[^a-zA-Z0-9_.-]/g,
      '-',
    );
    const url = URL.createObjectURL(
      new Blob([shown.map(text).join('\n') + '\n'], { type: 'text/plain;charset=utf-8' }),
    );
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    app.flash(`Saved ${filename}`);
  };
  const mark = () =>
    setLines((current) =>
      [
        ...current,
        {
          id: nextId.current++,
          prefix: '',
          ts: '',
          text: `──────── ${new Date().toLocaleTimeString()} ────────`,
          marker: true,
        },
      ].slice(-MAX_LINES),
    );

  const bindings: Binding[] = [
    { key: 's', label: 'Toggle AutoScroll', fn: () => setAutoscroll((a) => !a) },
    { key: 't', label: 'Toggle Timestamps', fn: () => setTimestamps((t) => !t) },
    { key: 'w', label: 'Toggle Wrap', fn: () => setWrap((w) => !w) },
    { key: 'shift+c', label: 'Clear', fn: clear },
    { key: 'f', label: 'Toggle FullScreen', fn: () => setFullscreen((f) => !f) },
    { key: 'shift+l', label: 'Toggle ColumnLock', fn: () => setColumnLock((locked) => !locked) },
    { key: 'ctrl+s', label: 'Save', fn: save },
    { key: 'm', label: 'Mark', fn: mark },
    { key: 'c', label: 'Copy', fn: copy },
    ...(multi
      ? []
      : [{ key: 'p', label: previous ? 'Logs Current' : 'Logs Previous', fn: () => setPrevious((p) => !p) }]),
    ...RANGES.map((x, i) => ({ key: x.key, label: x.label, hidden: true, fn: () => setRange(i) })),
    { key: 'r', label: 'Reconnect', hidden: true, fn: () => setSession((s) => s + 1) },
    { key: 'j', label: 'Down', hidden: true, fn: manual(() => scrollBy(20)) },
    { key: 'down', label: 'Down', hidden: true, fn: manual(() => scrollBy(20)) },
    { key: 'k', label: 'Up', hidden: true, fn: manual(() => scrollBy(-20)) },
    { key: 'up', label: 'Up', hidden: true, fn: manual(() => scrollBy(-20)) },
    { key: 'g', label: 'Top', hidden: true, fn: manual(() => scroller.current?.scrollTo({ top: 0 })) },
    { key: 'shift+g', label: 'Bottom', hidden: true, fn: () => scroller.current?.scrollTo({ top: 1e9 }) },
    { key: 'pgdn', label: 'Page Down', hidden: true, fn: manual(() => scrollBy(page())) },
    { key: 'ctrl+f', label: 'Page Down', hidden: true, fn: manual(() => scrollBy(page())) },
    { key: 'pgup', label: 'Page Up', hidden: true, fn: manual(() => scrollBy(-page())) },
    { key: 'ctrl+b', label: 'Page Up', hidden: true, fn: manual(() => scrollBy(-page())) },
  ];
  useViewKeys(bindings);

  // ---------- render ----------
  const target = multi
    ? `${spec.ns}/${spec.title ?? spec.labelSelector}`
    : `${spec.ns}/${spec.pod}${spec.container ? ':' + spec.container : spec.allContainers ? ':all' : ''}`;
  const mode = `${previous ? 'previous ' : ''}${RANGES[range].label}`;
  const title = (
    <>
      <span className="t-kind">Logs</span>(<span className="t-ns">{target}</span>)[
      <span className="t-count">{mode}</span>]{host.filter && <span className="t-filter"> &lt;/{host.filter}&gt;</span>}
    </>
  );

  const onOff = (label: string, on: boolean) => (
    <>
      <span className="lbl">{label}:</span>
      <span className={on ? 'val' : 'off'}>{on ? 'On' : 'Off'}</span>
      {'  '}
    </>
  );

  const renderText = (s: string) => {
    if (!re) return s;
    const out: React.ReactNode[] = [];
    let last = 0;
    re.lastIndex = 0;
    for (let m = re.exec(s); m; m = re.exec(s)) {
      if (!m[0]) {
        re.lastIndex++;
        continue;
      }
      out.push(s.slice(last, m.index), <mark key={m.index}>{m[0]}</mark>);
      last = m.index + m[0].length;
    }
    out.push(s.slice(last));
    return out;
  };

  return (
    <Frame title={title}>
      <div className="logs-status">
        {onOff('Autoscroll', autoscroll)}
        {onOff('Timestamps', timestamps)}
        {onOff('Wrap', wrap)}
        {onOff('ColumnLock', columnLock)}
        <span className="lbl">Range: </span>
        {RANGES.map((r, i) => (
          <button
            key={r.key}
            type="button"
            className={i === range ? 'range active' : 'range'}
            onClick={() => setRange(i)}
          >
            {r.key}:{r.label}
          </button>
        ))}
        <button type="button" className="range" onClick={() => setFullscreen((f) => !f)}>
          {fullscreen ? 'f:restore' : 'f:fullscreen'}
        </button>
        <button type="button" className="range" onClick={save}>
          Save
        </button>
        <button type="button" className="range" onClick={clear}>
          Clear
        </button>
        <button type="button" className="range" onClick={mark}>
          Mark
        </button>
        {conn === 'retry' && <span className="warn">Reconnecting…</span>}
        {conn === 'connecting' && <span className="off">Connecting…</span>}
      </div>
      <div
        ref={scroller}
        className={`logsbody ${wrap ? 'wrap' : ''}`}
        onWheel={(e) => e.deltaY < 0 && setAutoscroll(false)}
      >
        {shown.map((l) => (
          <div key={l.id} className={`ll ${l.err ? 'lerr' : ''} ${l.marker ? 'lmarker' : ''}`}>
            {l.prefix && (
              <span style={{ color: PREFIX_COLORS[hash(l.prefix) % PREFIX_COLORS.length] }}>{l.prefix}</span>
            )}
            {timestamps && l.ts && <span className="lts">{l.ts} </span>}
            {renderText(l.text) || ' '}
          </div>
        ))}
        {conn === 'ended' && <div className="lnote">— {note} —</div>}
        {conn !== 'ended' && !shown.length && conn === 'live' && <div className="lnote">Waiting for logs…</div>}
      </div>
    </Frame>
  );
}
