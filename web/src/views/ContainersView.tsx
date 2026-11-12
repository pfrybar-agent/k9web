import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, age, k8sPath } from '../api';
import { useApp } from '../appContext';
import { useViewHost, useViewKeys } from '../keys';
import type { Binding, ViewSpec } from '../types';
import Frame from '../components/Frame';

type Spec = Extract<ViewSpec, { kind: 'containers' }>;

interface CRow {
  name: string;
  init: boolean;
  image: string;
  ready: boolean;
  state: string;
  restarts: number;
  probes: string;
  cpuReq: string;
  cpuLim: string;
  memReq: string;
  memLim: string;
  ports: string;
  age: string;
  status: 'ok' | 'warn' | 'err' | 'done';
}

const ERR_STATES = /Error|BackOff|Err|Fail|OOMKilled|Invalid|Unknown/;

function stateOf(cs: any): { state: string; status: CRow['status'] } {
  const s = cs?.state;
  if (!s) return { state: 'Waiting', status: 'warn' };
  if (s.running) return { state: 'Running', status: cs.ready ? 'ok' : 'warn' };
  if (s.waiting) {
    const r = s.waiting.reason ?? 'Waiting';
    return { state: r, status: ERR_STATES.test(r) ? 'err' : 'warn' };
  }
  const r = s.terminated?.reason ?? 'Terminated';
  return { state: r, status: r === 'Completed' ? 'done' : 'err' };
}

export function containerRows(pod: any): CRow[] {
  const statuses = new Map<string, any>(
    [...(pod.status?.initContainerStatuses ?? []), ...(pod.status?.containerStatuses ?? [])].map((s: any) => [
      s.name,
      s,
    ]),
  );
  const started = age(pod.status?.startTime ?? pod.metadata?.creationTimestamp);
  const build = (c: any, init: boolean): CRow => {
    const cs = statuses.get(c.name);
    const { state, status } = stateOf(cs);
    const res = c.resources ?? {};
    return {
      name: c.name,
      init,
      image: c.image,
      ready: !!cs?.ready,
      state,
      restarts: cs?.restartCount ?? 0,
      probes: `${c.livenessProbe ? 'on' : 'off'}:${c.readinessProbe ? 'on' : 'off'}`,
      cpuReq: res.requests?.cpu ?? '',
      cpuLim: res.limits?.cpu ?? '',
      memReq: res.requests?.memory ?? '',
      memLim: res.limits?.memory ?? '',
      ports: (c.ports ?? [])
        .map((p: any) => (p.name ? `${p.name}:${p.containerPort}` : String(p.containerPort)))
        .join(','),
      age: started,
      status,
    };
  };
  return [
    ...(pod.spec?.initContainers ?? []).map((c: any) => build(c, true)),
    ...(pod.spec?.containers ?? []).map((c: any) => build(c, false)),
  ];
}

const REFRESH_MS = 2000;

export default function ContainersView({ spec }: { spec: Spec }) {
  const app = useApp();
  const host = useViewHost();
  const [pod, setPod] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [cursor, setCursor] = useState(0);
  const bodyRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      setPod(await api(k8sPath(app.ctx, 'v1/pods', spec.ns, spec.pod)));
      setError(null);
    } catch (e: any) {
      setError(e.message);
    }
  }, [app.ctx, spec.ns, spec.pod]);

  useEffect(() => {
    if (!host.active) return;
    load();
    const t = setInterval(load, REFRESH_MS);
    return () => clearInterval(t);
  }, [load, host.active]);

  const rows = useMemo(() => {
    let r = pod ? containerRows(pod) : [];
    if (host.filter) {
      let re: RegExp;
      try {
        re = new RegExp(host.filter, 'i');
      } catch {
        re = new RegExp(host.filter.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      }
      r = r.filter((c) => re.test(`${c.name} ${c.image} ${c.state} ${c.ports}`));
    }
    return r;
  }, [pod, host.filter]);

  const cur = Math.min(cursor, Math.max(0, rows.length - 1));
  const current = rows[cur];
  useEffect(() => {
    bodyRef.current?.querySelector(`[data-row="${cur}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [cur]);

  const move = (d: number) => setCursor(Math.max(0, Math.min(rows.length - 1, cur + d)));
  const logs = (previous = false) =>
    current && app.push({ kind: 'logs', ns: spec.ns, pod: spec.pod, container: current.name, previous });
  const shell = () => current && app.push({ kind: 'shell', ns: spec.ns, pod: spec.pod, container: current.name });

  const bindings: Binding[] = [];
  if (current) {
    bindings.push(
      { key: 'enter', label: 'Logs', fn: () => logs() },
      { key: 'l', label: 'Logs', hidden: true, fn: () => logs() },
      { key: 'p', label: 'Logs Previous', fn: () => logs(true) },
      { key: 's', label: 'Shell', fn: shell },
    );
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
  );
  useViewKeys(bindings);

  const title = (
    <>
      <span className="t-kind">Containers</span>(
      <span className="t-ns">
        {spec.ns}/{spec.pod}
      </span>
      )[
      <span className="t-count">{rows.length}</span>]
      {host.filter && <span className="t-filter"> &lt;/{host.filter}&gt;</span>}
    </>
  );

  const heads = [
    'NAME',
    'PF',
    'IMAGE',
    'READY',
    'STATE',
    'INIT',
    'RESTARTS',
    'PROBES(L:R)',
    'CPU/R',
    'MEM/R',
    'CPU/L',
    'MEM/L',
    'PORTS',
    'AGE',
  ];
  return (
    <Frame title={title}>
      <div className="table-wrap" ref={bodyRef}>
        {error && <div className="err">{error}</div>}
        {!pod && !error && <div className="dim">Loading…</div>}
        {pod && (
          <table className="rtable">
            <thead>
              <tr>
                {heads.map((h) => (
                  <th key={h}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((c, i) => (
                <tr
                  key={`${c.init}/${c.name}`}
                  data-row={i}
                  className={`st-${c.status} ${i === cur ? 'cursor' : ''}`}
                  onClick={() => setCursor(i)}
                  onDoubleClick={() => app.push({ kind: 'logs', ns: spec.ns, pod: spec.pod, container: c.name })}
                >
                  <td>{c.name}</td>
                  <td></td>
                  <td>{c.image}</td>
                  <td>{String(c.ready)}</td>
                  <td>{c.state}</td>
                  <td>{String(c.init)}</td>
                  <td>{c.restarts}</td>
                  <td>{c.probes}</td>
                  <td>{c.cpuReq}</td>
                  <td>{c.memReq}</td>
                  <td>{c.cpuLim}</td>
                  <td>{c.memLim}</td>
                  <td>{c.ports}</td>
                  <td>{c.age}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </Frame>
  );
}
