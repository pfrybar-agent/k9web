import { useCallback, useEffect, useState } from 'react';
import type { ViewSpec } from '../types';
import TextPane from '../components/TextPane';
import { api } from '../api';
import { useApp } from '../appContext';
import { useViewHost } from '../keys';
type Spec = Extract<ViewSpec, { kind: 'describe' }>;
export default function DescribeView({ spec }: { spec: Spec }) {
  const app = useApp(),
    host = useViewHost();
  const [text, setText] = useState(''),
    [error, setError] = useState<string | null>(null),
    [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    try {
      const q = new URLSearchParams({ gvr: spec.gvr, name: spec.name });
      if (spec.ns) q.set('ns', spec.ns);
      setText(await api<string>(`api/c/${encodeURIComponent(app.ctx)}/describe?${q}`));
      setError(null);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, [app.ctx, spec]);
  useEffect(() => {
    if (!host.active) return;
    load();
    const t = setInterval(load, 2500);
    return () => clearInterval(t);
  }, [load, host.active]);
  return (
    <TextPane
      title={
        <>
          <span className="t-kind">Describe</span>({app.byGvr(spec.gvr)?.kind ?? spec.gvr}/{spec.ns ?? app.ns}/
          {spec.name})
        </>
      }
      text={text}
      colorize={(line) => {
        const m = /^(\s*[^:]+:)(.*)$/.exec(line);
        return m ? (
          <>
            <span className="y-key">{m[1]}</span>
            <span>{m[2]}</span>
          </>
        ) : (
          line
        );
      }}
      bindings={[
        { key: 'y', label: 'YAML', fn: () => app.push({ kind: 'yaml', gvr: spec.gvr, ns: spec.ns, name: spec.name }) },
        { key: 'e', label: 'Edit', fn: () => app.push({ kind: 'edit', gvr: spec.gvr, ns: spec.ns, name: spec.name }) },
      ]}
      loading={loading}
      error={error}
    />
  );
}
