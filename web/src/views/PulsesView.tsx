import { useEffect, useState } from 'react';
import { useApp } from '../appContext';
import Frame from '../components/Frame';
import { useViewHost, useViewKeys } from '../keys';
import { useSnapshot } from './overviewUtils';
import './overviews.css';

interface Tile {
  title: string;
  gvr: string;
  ok: number | null;
  failing: number | null;
  total: number | null;
  error?: string;
}
interface Snapshot {
  namespace: string;
  tiles: Tile[];
  cpu: number | null;
  mem: number | null;
  metricsError?: string;
  sampledAt: string;
}
interface Sample {
  at: string;
  failing: Record<string, number | null>;
  cpu: number | null;
  mem: number | null;
}

function Sparkline({
  values,
  color,
  label,
  maximum,
}: {
  values: (number | null)[];
  color: string;
  label: string;
  maximum?: number;
}) {
  const max = Math.max(maximum ?? 1, ...values.filter((v): v is number => v !== null));
  // Null samples break the trace instead of inventing a zero measurement.
  const points = values.map((value, i) => (value === null ? null : [2 + (i * 296) / 59, 46 - (value / max) * 42]));
  let path = '';
  points.forEach((point, i) => {
    if (point) path += `${!i || !points[i - 1] ? 'M' : 'L'}${point[0]},${point[1]} `;
  });
  const last = points[points.length - 1];
  return (
    <svg viewBox="0 0 300 50" preserveAspectRatio="none" role="img" aria-label={label} className="pulse-spark">
      <path d="M0 46H300" stroke="var(--dim)" opacity="0.35" />
      <path d={path} fill="none" stroke={color} strokeWidth="2" vectorEffect="non-scaling-stroke" />
      {last && <circle cx={last[0]} cy={last[1]} r="2" fill={color} />}
    </svg>
  );
}

export default function PulsesView() {
  const app = useApp();
  const host = useViewHost();
  const scope = `${app.ctx}/${app.ns}`;
  const { data, error } = useSnapshot<Snapshot>(
    `api/c/${encodeURIComponent(app.ctx)}/pulses?ns=${encodeURIComponent(app.ns)}`,
    host.active,
  );
  const [cursor, setCursor] = useState(0);
  const [histories, setHistories] = useState<Record<string, Sample[]>>({});
  const history = histories[scope] ?? [];
  useEffect(() => {
    if (!data || data.namespace !== app.ns) return;
    setHistories((all) => {
      const previous = all[scope] ?? [];
      const next =
        previous.at(-1)?.at === data.sampledAt
          ? previous
          : [
              ...previous,
              {
                at: data.sampledAt,
                failing: Object.fromEntries(data.tiles.map((t) => [t.gvr, t.failing])),
                cpu: data.cpu,
                mem: data.mem,
              },
            ].slice(-60);
      return { ...all, [scope]: next };
    });
  }, [data, scope]);
  const tiles = data?.tiles ?? [];
  const open = (tile?: Tile) => {
    if (tile) {
      app.push({ kind: 'table', gvr: tile.gvr, ns: app.byGvr(tile.gvr)?.namespaced ? app.ns : undefined });
    }
  };
  const move = (delta: number) => setCursor((c) => Math.max(0, Math.min(tiles.length - 1, c + delta)));
  useViewKeys([
    { key: 'enter', label: 'Open resource', fn: () => open(tiles[cursor]) },
    ...tiles.slice(0, 9).map((tile, i) => ({ key: String(i + 1), label: tile.title, fn: () => open(tile) })),
    ...['j', 'down', 'right', 'tab'].map((key) => ({ key, label: 'Next tile', hidden: true, fn: () => move(1) })),
    ...['k', 'up', 'left', 'shift+tab'].map((key) => ({
      key,
      label: 'Previous tile',
      hidden: true,
      fn: () => move(-1),
    })),
    { key: 'g', label: 'First tile', hidden: true, fn: () => setCursor(0) },
    { key: 'shift+g', label: 'Last tile', hidden: true, fn: () => setCursor(Math.max(0, tiles.length - 1)) },
  ]);
  return (
    <Frame
      title={
        <>
          <span className="t-kind">Pulses</span>(
          <span className="t-ns">{app.ns === 'all' ? 'all namespaces' : app.ns}</span>)
        </>
      }
    >
      <div className="pulses-scroll">
        <div className="pulse-caption">
          Resource health · 5s refresh · {history.length}/60 samples
          {data && ` · ${new Date(data.sampledAt).toLocaleTimeString()}`}
        </div>
        {error && <div className="err">{error}</div>}
        {!data && !error && <div className="dim">Sampling cluster…</div>}
        <div className="pulses-grid">
          {tiles.map((tile, i) => (
            <div
              key={tile.gvr}
              data-row={i}
              className={`pulse-tile ${cursor === i ? 'selected' : ''}`}
              onClick={() => setCursor(i)}
              onDoubleClick={() => open(tile)}
            >
              <div className="pulse-title">
                {i < 9 && <span className="key">&lt;{i + 1}&gt;</span>} {tile.title}
                <button onClick={() => open(tile)} aria-label={`Open ${tile.title}`}>
                  ↵
                </button>
              </div>
              <div className="pulse-counts">
                <span className="pulse-ok">
                  {tile.ok ?? '—'} <small>ok</small>
                </span>
                <span className={tile.failing ? 'pulse-bad' : 'pulse-muted'}>
                  {tile.failing ?? '—'} <small>{tile.title === 'Events' ? 'warnings' : 'failing'}</small>
                </span>
                <span className="pulse-muted">
                  {tile.total ?? '—'} <small>total</small>
                </span>
              </div>
              {tile.error && (
                <div className="pulse-error" title={tile.error}>
                  {tile.error}
                </div>
              )}
              <Sparkline
                values={history.map((h) => h.failing[tile.gvr] ?? null)}
                color={tile.failing ? 'var(--row-err)' : 'var(--row-ok)'}
                label={`${tile.title} ${tile.title === 'Events' ? 'warning' : 'failing'} count history`}
              />
              {tile.title === 'Nodes' ? (
                <div className="node-metrics">
                  <div>
                    CPU <b>{data?.cpu === null ? 'n/a' : `${data?.cpu}%`}</b>
                    <Sparkline
                      values={history.map((h) => h.cpu)}
                      color="var(--row-warn)"
                      label="Nodes CPU utilization history"
                      maximum={100}
                    />
                  </div>
                  <div>
                    MEM <b>{data?.mem === null ? 'n/a' : `${data?.mem}%`}</b>
                    <Sparkline
                      values={history.map((h) => h.mem)}
                      color="var(--title-ns)"
                      label="Nodes memory utilization history"
                      maximum={100}
                    />
                  </div>
                  {data?.metricsError && (
                    <div className="pulse-error" title={data.metricsError}>
                      Metrics unavailable
                    </div>
                  )}
                </div>
              ) : (
                <div className="pulse-caption">
                  {tile.title === 'Events' ? 'Warning events' : 'Failing resources'} · last 5 minutes
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    </Frame>
  );
}
