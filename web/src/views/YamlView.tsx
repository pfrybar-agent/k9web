import { useCallback, useEffect, useState } from 'react';
import type { ViewSpec, Binding } from '../types';
import TextPane from '../components/TextPane';
import { api } from '../api';
import { useApp } from '../appContext';
import { useViewHost } from '../keys';
type Spec = Extract<ViewSpec, { kind: 'yaml' }>;
export default function YamlView({ spec }: { spec: Spec }) {
  const app = useApp(),
    host = useViewHost();
  const [text, setText] = useState(''),
    [error, setError] = useState<string | null>(null),
    [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const q = new URLSearchParams({ gvr: spec.gvr, name: spec.name });
      if (spec.ns) q.set('ns', spec.ns);
      setText(await api<string>(`api/c/${encodeURIComponent(app.ctx)}/yaml?${q}`));
      setError(null);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, [app.ctx, spec]);
  useEffect(() => {
    load();
  }, [load]);
  const bindings: Binding[] = [
    { key: 'e', label: 'Edit', fn: () => app.push({ kind: 'edit', gvr: spec.gvr, ns: spec.ns, name: spec.name }) },
    { key: 'r', label: 'Refresh', fn: load },
  ];
  const colorize = (line: string) => {
    const m = /^(\s*)([^:#][^:]*:)(\s*)(.*)$/.exec(line);
    return m ? (
      <>
        {m[1]}
        <span className="y-key">{m[2]}</span>
        {m[3]}
        <span className="y-val">{m[4]}</span>
      </>
    ) : (
      line
    );
  };
  return (
    <TextPane
      title={
        <>
          <span className="t-kind">Yaml</span>(<span className="t-ns">{app.byGvr(spec.gvr)?.kind ?? spec.gvr}</span>/
          <span className="t-ns">{spec.ns ?? app.ns}</span>/{spec.name})
        </>
      }
      text={text}
      colorize={colorize}
      bindings={bindings}
      loading={loading}
      error={error}
    />
  );
}
