import { useEffect, useRef, useState } from 'react';
import type { Binding, ViewSpec } from '../types';
import TextPane from '../components/TextPane';
import { api } from '../api';
import { useApp } from '../appContext';
import { editActions, useAllowed } from '../authz';
import { useViewHost } from '../keys';
import { objectViewUrl, objectViewName } from './YamlView';

type Spec = Extract<ViewSpec, { kind: 'describe' }>;

function colorizeDescribe(line: string) {
  // A field label has a single separator, followed by whitespace or end of line.
  // Excludes event rows, URLs, image tags, timestamps, and map entries containing '='.
  const match = /^(\s*[A-Za-z0-9_][A-Za-z0-9_./()-]*(?: [A-Za-z0-9_./()-]+)*:)(?=\s|$)(.*)$/.exec(line);
  return match ? (
    <>
      <span className="y-key">{match[1]}</span>
      {match[2]}
    </>
  ) : (
    line
  );
}

export default function DescribeView({ spec }: { spec: Spec }) {
  const app = useApp();
  const host = useViewHost();
  const allowed = useAllowed(app.ctx, app.byGvr(spec.gvr), spec.ns, editActions);
  const canEdit = editActions.some(allowed);
  const [paused, setPaused] = useState(false);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const lastRefreshVersion = useRef(0);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const url = objectViewUrl(app.ctx, 'describe', spec);

  useEffect(() => {
    if (!host.active) return;
    const manualRefresh = lastRefreshVersion.current !== refreshVersion;
    lastRefreshVersion.current = refreshVersion;
    if (paused && !manualRefresh) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const result = await api<string>(url);
        if (!cancelled) {
          setText(result);
          setError(null);
        }
      } catch (error: any) {
        if (!cancelled) setError(error.message);
      } finally {
        if (!cancelled) {
          setLoading(false);
          if (!paused) timer = setTimeout(refresh, 2500);
        }
      }
    }
    void refresh();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [url, host.active, paused, refreshVersion]);

  const bindings: Binding[] = [
    { key: 'y', label: 'YAML', fn: () => app.push({ ...spec, kind: 'yaml' }) },
    ...(canEdit ? [{ key: 'e', label: 'Edit', fn: () => app.push({ ...spec, kind: 'edit' }) }] : []),
    { key: 'r', label: paused ? 'Resume Auto-Refresh' : 'Pause Auto-Refresh', fn: () => setPaused((value) => !value) },
    { key: 'ctrl+r', label: 'Refresh', fn: () => setRefreshVersion((value) => value + 1) },
  ];

  return (
    <TextPane
      title={
        <>
          <span className="t-kind">Describe</span>({objectViewName(app.byGvr(spec.gvr)?.kind ?? spec.gvr, spec)})
          {paused && <span className="dim"> [paused]</span>}
        </>
      }
      text={text}
      colorize={colorizeDescribe}
      loading={loading}
      error={error}
      bindings={bindings}
    />
  );
}
