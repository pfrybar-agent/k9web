import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { useApp } from '../appContext';
import { useViewHost, useViewKeys } from '../keys';
import type { Binding, Column, Row, ViewSpec } from '../types';
import Frame from '../components/Frame';
import { rowActions } from '../actions';
import { drill } from './drill';
import { rowStatus } from './status';

type Spec = Extract<ViewSpec, { kind: 'table' }>;

interface TableData {
  columns: Column[];
  rows: Row[];
}

const SORT_KEYS: Record<string, string> = {
  n: 'Name',
  a: 'Age',
  s: 'Status',
  r: 'Ready',
  t: 'Restarts',
  c: 'CPU',
  m: 'MEM',
  i: 'IP',
  o: 'Node',
};
const REFRESH_MS = 2000;

function parseQuantity(v: string): number | null {
  if (v === '' || v === 'n/a' || v === '<none>') return null;
  const r = /^(\d+)\/(\d+)$/.exec(v);
  if (r) return +r[1] / Math.max(1, +r[2]);
  const n = /^-?\d+(\.\d+)?/.exec(v);
  return n && n[0].length === v.replace(/\s*\(.*\)$/, '').length ? parseFloat(v) : null;
}

export default function TableView({ spec }: { spec: Spec }) {
  const app = useApp();
  const host = useViewHost();
  const res = app.byGvr(spec.gvr);
  const ns = res?.namespaced ? (spec.ns ?? app.ns) : undefined;
  const allNs = !!res?.namespaced && (!ns || ns === 'all');

  const [data, setData] = useState<TableData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [wide, setWide] = useState(false);
  const [sort, setSort] = useState<{ col: string; desc: boolean }>({ col: 'Name', desc: false });
  const [cursor, setCursor] = useState(0);
  const [marked, setMarked] = useState<Set<string>>(new Set());
  const cursorUid = useRef<string | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  // "/-l app=x" => server-side label selector; anything else => client-side regex.
  const filterLabel = host.filter.startsWith('-l ') ? host.filter.slice(3).trim() : '';
  const labelSelector = [spec.labelSelector, filterLabel].filter(Boolean).join(',') || undefined;

  const load = useCallback(async () => {
    if (!res) return;
    const q = new URLSearchParams({ gvr: spec.gvr });
    if (ns) q.set('ns', ns);
    if (labelSelector) q.set('labelSelector', labelSelector);
    if (spec.fieldSelector) q.set('fieldSelector', spec.fieldSelector);
    try {
      const d = await api<{ columns: Column[]; rows: { cells: any[]; object: any }[] }>(
        `api/c/${encodeURIComponent(app.ctx)}/table?${q}`,
      );
      const rows: Row[] = d.rows.map((r) => ({
        ...r,
        name: r.object?.metadata?.name ?? String(r.cells[0]),
        namespace: r.object?.metadata?.namespace,
        uid: r.object?.metadata?.uid ?? `${r.object?.metadata?.namespace}/${r.cells[0]}`,
      }));
      setData({ columns: d.columns, rows });
      setError(null);
    } catch (e: any) {
      setError(e.message);
    }
  }, [res, spec.gvr, ns, labelSelector, spec.fieldSelector, app.ctx]);

  // reset when the query changes
  useEffect(() => {
    setData(null);
    setMarked(new Set());
  }, [spec.gvr, ns, labelSelector, spec.fieldSelector, app.ctx]);

  useEffect(() => {
    if (!host.active) return;
    load();
    const t = setInterval(load, REFRESH_MS);
    return () => clearInterval(t);
  }, [load, host.active]);

  // ---------- derive visible columns/rows ----------
  const view = useMemo(() => {
    if (!data) return null;
    let cols = data.columns.map((c, i) => ({ ...c, idx: i }));
    if (!wide) cols = cols.filter((c) => c.priority === 0);
    const display: { name: string; idx: number; numeric?: boolean }[] = [];
    if (allNs) display.push({ name: 'Namespace', idx: -1 });
    display.push(...cols.map((c) => ({ name: c.name, idx: c.idx })));
    const cellText = (r: Row, idx: number) => (idx === -1 ? (r.namespace ?? '') : fmtCell(r.cells[idx]));

    let rows = data.rows;
    if (spec.ownerUid)
      rows = rows.filter((r) => r.object?.metadata?.ownerReferences?.some((o: any) => o.uid === spec.ownerUid));
    const f = host.filter;
    if (f && !f.startsWith('-l ')) {
      const inverse = f.startsWith('!');
      const pat = inverse ? f.slice(1) : f;
      let re: RegExp;
      try {
        re = new RegExp(pat, 'i');
      } catch {
        re = new RegExp(pat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      }
      rows = rows.filter((r) => {
        const hit = re.test(r.cells.map(fmtCell).join(' ') + ' ' + (r.namespace ?? ''));
        return inverse ? !hit : hit;
      });
    }

    // sort
    const sc =
      display.find((c) => c.name.toLowerCase() === sort.col.toLowerCase()) ?? display.find((c) => c.name === 'Name');
    const dir = sort.desc ? -1 : 1;
    rows = [...rows].sort((a, b) => {
      if (sc?.name === 'Age' || sc?.name === 'Created At') {
        const ta = a.object?.metadata?.creationTimestamp ?? '';
        const tb = b.object?.metadata?.creationTimestamp ?? '';
        return (ta < tb ? 1 : ta > tb ? -1 : 0) * dir;
      }
      if (sc) {
        const va = cellText(a, sc.idx);
        const vb = cellText(b, sc.idx);
        const na = parseQuantity(va);
        const nb = parseQuantity(vb);
        if (na !== null && nb !== null && na !== nb) return (na - nb) * dir;
        const c = va.localeCompare(vb, undefined, { numeric: true });
        if (c) return c * dir;
      }
      if (allNs) {
        const c = (a.namespace ?? '').localeCompare(b.namespace ?? '');
        if (c) return c;
      }
      return a.name.localeCompare(b.name, undefined, { numeric: true });
    });
    return { display, rows, cellText, sortCol: sc?.name };
  }, [data, wide, allNs, host.filter, sort, spec.ownerUid]);

  // keep cursor on the same object across refreshes
  const rows = view?.rows ?? [];
  useEffect(() => {
    if (!rows.length) return;
    const uid = cursorUid.current;
    const i = uid ? rows.findIndex((r) => r.uid === uid) : -1;
    if (i >= 0 && i !== cursor) setCursor(i);
    else if (i < 0 && cursor >= rows.length) setCursor(rows.length - 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows]);
  useEffect(() => {
    cursorUid.current = rows[cursor]?.uid ?? null;
    bodyRef.current?.querySelector(`[data-row="${cursor}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [cursor, rows]);

  const move = (d: number) => setCursor((c) => Math.max(0, Math.min(rows.length - 1, c + d)));
  const pageSize = () => Math.max(1, Math.floor((bodyRef.current?.clientHeight ?? 400) / 22) - 2);
  const current = rows[cursor];
  const selected = (): Row[] => {
    if (marked.size) return rows.filter((r) => marked.has(r.uid));
    return current ? [current] : [];
  };

  // ---------- bindings ----------
  const bindings: Binding[] = [];
  if (res) {
    if (res.namespaced) {
      bindings.push({ key: '0', label: 'all', fn: () => app.setNs('all') });
      app.recentNs
        .slice(0, 9)
        .forEach((n, i) => bindings.push({ key: String(i + 1), label: n, fn: () => app.setNs(n) }));
    }
    if (current) {
      bindings.push({ key: 'enter', label: 'View', fn: () => drill(app, res, current) });
      if (res.verbs.includes('get')) {
        bindings.push({
          key: 'd',
          label: 'Describe',
          fn: () => app.push({ kind: 'describe', gvr: res.gvr, ns: current.namespace, name: current.name }),
        });
        bindings.push({
          key: 'y',
          label: 'YAML',
          fn: () => app.push({ kind: 'yaml', gvr: res.gvr, ns: current.namespace, name: current.name }),
        });
      }
      if (res.verbs.includes('update'))
        bindings.push({
          key: 'e',
          label: 'Edit',
          fn: () => app.push({ kind: 'edit', gvr: res.gvr, ns: current.namespace, name: current.name }),
        });
      for (const a of rowActions)
        if (a.when(res))
          bindings.push({
            key: a.key,
            label: a.label,
            danger: a.danger,
            fn: () => {
              Promise.resolve(a.run(app, res, selected())).catch((e) => app.flash(String(e?.message ?? e), 'error'));
            },
          });
    }
    bindings.push({ key: 'ctrl+w', label: wide ? 'Narrow' : 'Wide', fn: () => setWide((w) => !w) });
    for (const [k, col] of Object.entries(SORT_KEYS))
      if (view?.display.some((c) => c.name === col))
        bindings.push({
          key: `shift+${k}`,
          label: `Sort ${col}`,
          hidden: true,
          fn: () => setSort((s) => ({ col, desc: s.col === col ? !s.desc : col === 'Age' ? false : false })),
        });
  }
  bindings.push(
    { key: 'j', label: 'Down', hidden: true, fn: () => move(1) },
    { key: 'down', label: 'Down', hidden: true, fn: () => move(1) },
    { key: 'k', label: 'Up', hidden: true, fn: () => move(-1) },
    { key: 'up', label: 'Up', hidden: true, fn: () => move(-1) },
    { key: 'g', label: 'Top', hidden: true, fn: () => setCursor(0) },
    { key: 'home', label: 'Top', hidden: true, fn: () => setCursor(0) },
    { key: 'shift+g', label: 'Bottom', hidden: true, fn: () => setCursor(rows.length - 1) },
    { key: 'end', label: 'Bottom', hidden: true, fn: () => setCursor(rows.length - 1) },
    { key: 'pgdn', label: 'Page Down', hidden: true, fn: () => move(pageSize()) },
    { key: 'ctrl+f', label: 'Page Down', hidden: true, fn: () => move(pageSize()) },
    { key: 'pgup', label: 'Page Up', hidden: true, fn: () => move(-pageSize()) },
    { key: 'ctrl+b', label: 'Page Up', hidden: true, fn: () => move(-pageSize()) },
    {
      key: 'space',
      label: 'Mark',
      hidden: true,
      fn: () => {
        if (!current) return;
        setMarked((m) => {
          const n = new Set(m);
          n.has(current.uid) ? n.delete(current.uid) : n.add(current.uid);
          return n;
        });
        move(1);
      },
    },
    { key: 'ctrl+\\', label: 'Clear Marks', hidden: true, fn: () => setMarked(new Set()) },
  );
  useViewKeys(bindings);

  // ---------- render ----------
  const kindTitle = res ? res.name.charAt(0).toUpperCase() + res.name.slice(1) : spec.gvr;
  const title = (
    <>
      <span className="t-kind">{kindTitle}</span>
      {res?.namespaced && (
        <>
          (<span className="t-ns">{allNs ? 'all' : ns}</span>)
        </>
      )}
      {spec.title && (
        <>
          (<span className="t-ns">{spec.title}</span>)
        </>
      )}
      [<span className="t-count">{rows.length}</span>]
      {host.filter && <span className="t-filter"> &lt;/{host.filter}&gt;</span>}
    </>
  );

  return (
    <Frame title={title}>
      <div className="table-wrap" ref={bodyRef}>
        {!res && <div className="err">Unknown resource {spec.gvr}</div>}
        {error && <div className="err">{error}</div>}
        {res && !data && !error && <div className="dim">Loading…</div>}
        {view && (
          <table className="rtable">
            <thead>
              <tr>
                {view.display.map((c) => (
                  <th
                    key={c.name}
                    onClick={() => setSort((s) => ({ col: c.name, desc: s.col === c.name ? !s.desc : false }))}
                    className={view.sortCol === c.name ? 'sorted' : ''}
                  >
                    {c.name.toUpperCase()}
                    {view.sortCol === c.name ? (sort.desc ? '↓' : '↑') : ''}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {view.rows.map((r, i) => (
                <tr
                  key={r.uid}
                  data-row={i}
                  className={`st-${rowStatus(res!, data!.columns, r)} ${i === cursor ? 'cursor' : ''} ${marked.has(r.uid) ? 'marked' : ''}`}
                  onClick={() => setCursor(i)}
                  onDoubleClick={() => res && drill(app, res, r)}
                >
                  {view.display.map((c) => (
                    <td key={c.name}>{view.cellText(r, c.idx)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </Frame>
  );
}

function fmtCell(v: any): string {
  if (v === null || v === undefined) return '';
  if (Array.isArray(v)) return v.join(',');
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}
