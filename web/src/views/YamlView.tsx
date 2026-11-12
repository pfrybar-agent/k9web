import { useCallback, useEffect, useState } from 'react';
import type { ViewSpec, Binding } from '../types';
import TextPane from '../components/TextPane';
import { api } from '../api';
import { useApp } from '../appContext';
import { editActions, useAllowed } from '../authz';

type Spec = Extract<ViewSpec, { kind: 'yaml' }>;
type ObjectSpec = Extract<ViewSpec, { kind: 'yaml' | 'describe' | 'edit' }>;

/** Shared by all three object inspection views. Never infer scope from app.ns. */
export function objectViewUrl(ctx: string, operation: 'yaml' | 'describe', spec: ObjectSpec): string {
  const query = new URLSearchParams({ gvr: spec.gvr, name: spec.name });
  if (spec.ns && spec.ns !== 'all') query.set('ns', spec.ns);
  return `api/c/${encodeURIComponent(ctx)}/${operation}?${query}`;
}

export function objectViewName(kind: string, spec: ObjectSpec): string {
  return [kind, spec.ns, spec.name].filter(Boolean).join('/');
}

/** Separate comments only outside quoted strings. A # in a scalar or URL stays intact. */
function commentOffset(line: string): number {
  let quote = '';
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (quote === '"' && char === '\\') {
      i++;
      continue;
    }
    if (quote) {
      if (char === quote) {
        if (quote === "'" && line[i + 1] === "'") i++;
        else quote = '';
      }
    } else if ((char === '"' || char === "'") && (i === 0 || /[\s:[{,-]/.test(line[i - 1]))) quote = char;
    else if (char === '#' && (i === 0 || /\s/.test(line[i - 1]))) return i;
  }
  return -1;
}

export function colorizeYaml(line: string) {
  const offset = commentOffset(line);
  const code = offset < 0 ? line : line.slice(0, offset);
  const comment = offset < 0 ? '' : line.slice(offset);
  const match = /^(\s*(?:-\s+)?)("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s:#][^:]*)(:)(?=\s|$)(.*)$/.exec(code);
  return (
    <>
      {match ? (
        <>
          {match[1]}
          <span className="y-key">
            {match[2]}
            {match[3]}
          </span>
          <span className="y-val">{match[4]}</span>
        </>
      ) : (
        code
      )}
      {comment && <span className="dim">{comment}</span>}
    </>
  );
}

export default function YamlView({ spec }: { spec: Spec }) {
  const app = useApp();
  const allowed = useAllowed(app.ctx, app.byGvr(spec.gvr), spec.ns, editActions);
  const canEdit = editActions.some(allowed);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const url = objectViewUrl(app.ctx, 'yaml', spec);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      setText(await api<string>(url));
      setError(null);
    } catch (error: any) {
      setError(error.message);
    } finally {
      setLoading(false);
    }
  }, [url]);

  useEffect(() => {
    void load();
  }, [load]);
  const bindings: Binding[] = [
    ...(canEdit ? [{ key: 'e', label: 'Edit', fn: () => app.push({ ...spec, kind: 'edit' }) }] : []),
    { key: 'r', label: 'Refresh', fn: load },
  ];
  return (
    <TextPane
      title={
        <>
          <span className="t-kind">Yaml</span>({objectViewName(app.byGvr(spec.gvr)?.kind ?? spec.gvr, spec)})
        </>
      }
      text={text}
      colorize={colorizeYaml}
      bindings={bindings}
      loading={loading}
      error={error}
    />
  );
}
