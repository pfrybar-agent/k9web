import { useCallback, useEffect, useRef, useState } from 'react';
import type { ViewSpec } from '../types';
import Frame from '../components/Frame';
import { api } from '../api';
import { useApp } from '../appContext';
import { useViewHost } from '../keys';
type Spec = Extract<ViewSpec, { kind: 'edit' }>;
export default function EditView({ spec }: { spec: Spec }) {
  const app = useApp(),
    host = useViewHost();
  const [text, setText] = useState(''),
    [original, setOriginal] = useState(''),
    [error, setError] = useState(''),
    [loading, setLoading] = useState(true);
  const ref = useRef<HTMLTextAreaElement>(null);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const q = new URLSearchParams({ gvr: spec.gvr, name: spec.name });
      if (spec.ns) q.set('ns', spec.ns);
      const y = await api<string>(`api/c/${encodeURIComponent(app.ctx)}/yaml?${q}`);
      setText(y);
      setOriginal(y);
      setError('');
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, [app.ctx, spec]);
  useEffect(() => {
    load();
  }, [load]);
  const save = async () => {
    try {
      const q = new URLSearchParams({ gvr: spec.gvr, name: spec.name });
      if (spec.ns) q.set('ns', spec.ns);
      const result = await api<string>(`api/c/${encodeURIComponent(app.ctx)}/yaml?${q}`, {
        method: 'PUT',
        body: text,
        contentType: 'application/yaml',
      });
      setOriginal(result);
      app.flash(`${app.byGvr(spec.gvr)?.kind ?? 'Resource'} ${spec.name} edited`);
      app.pop();
    } catch (e: any) {
      setError(e.message);
    }
  };
  useEffect(() => {
    if (!host.active) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (text !== original)
          void app.confirm('Discard unsaved changes?', { title: 'Cancel Edit' }).then((ok) => ok && app.pop());
        else app.pop();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void save();
      } else if (e.key === 'Tab') {
        e.preventDefault();
        const el = ref.current;
        if (!el) return;
        const a = el.selectionStart,
          b = el.selectionEnd;
        const n = text.slice(0, a) + '  ' + text.slice(b);
        setText(n);
        requestAnimationFrame(() => el.setSelectionRange(a + 2, a + 2));
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [host.active, text, original, app]);
  return (
    <Frame
      title={
        <>
          <span className="t-kind">Edit</span>({app.byGvr(spec.gvr)?.kind ?? spec.gvr}/{spec.ns ?? app.ns}/{spec.name})
        </>
      }
    >
      <div
        data-capture-keys
        className="edit-view"
        style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}
      >
        {error && <div className="err">{error}</div>}
        {loading ? (
          <div className="dim">Loading…</div>
        ) : (
          <textarea
            ref={ref}
            spellCheck={false}
            value={text}
            onChange={(e) => setText(e.target.value)}
            autoFocus
            style={{
              flex: 1,
              minHeight: 0,
              width: '100%',
              resize: 'none',
              background: 'transparent',
              color: 'var(--fg)',
              fontFamily: 'var(--mono)',
              fontSize: 'inherit',
              lineHeight: 1.45,
              border: 0,
              outline: 0,
              padding: '0.5em',
              whiteSpace: 'pre',
              overflow: 'auto',
            }}
          />
        )}
      </div>
    </Frame>
  );
}
