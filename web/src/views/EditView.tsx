import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { ViewSpec } from '../types';
import Frame from '../components/Frame';
import { api, ApiError } from '../api';
import { useApp } from '../appContext';
import { editActions, useAllowed } from '../authz';
import { useViewHost, useViewKeys } from '../keys';
import { objectViewUrl, objectViewName } from './YamlView';

type Spec = Extract<ViewSpec, { kind: 'edit' }>;

export default function EditView({ spec }: { spec: Spec }) {
  const app = useApp();
  const host = useViewHost();
  const allowed = useAllowed(app.ctx, app.byGvr(spec.gvr), spec.ns, editActions);
  const canEdit = editActions.some(allowed);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const saving = useRef(false);
  const [text, setText] = useState('');
  const [original, setOriginal] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const url = objectViewUrl(app.ctx, 'yaml', spec);
  const dirty = text !== original;

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const result = await api<string>(url);
      setText(result);
      setOriginal(result);
      setError('');
    } catch (error: any) {
      setError(error.message);
    } finally {
      setLoading(false);
    }
  }, [url]);

  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (host.active && !loading) textarea.current?.focus();
  }, [host.active, loading]);

  async function cancel() {
    if (saving.current) return;
    if (!dirty || (await app.confirm('Discard unsaved changes?', { title: 'Cancel Edit' }))) app.pop();
  }

  async function reload() {
    if (saving.current) return;
    if (!dirty || (await app.confirm('Discard changes and reload the current resource?', { title: 'Reload' })))
      await load();
  }

  async function save() {
    if (loading || saving.current || !canEdit) return;
    saving.current = true;
    setBusy(true);
    try {
      await api<string>(url, {
        method: allowed(editActions[0]) ? 'PUT' : 'PATCH',
        body: text,
        contentType: 'application/yaml',
      });
      app.flash(`${app.byGvr(spec.gvr)?.kind ?? 'Resource'} ${spec.name} edited`);
      app.pop();
    } catch (error: unknown) {
      setError(
        error instanceof ApiError && error.status === 409
          ? 'Conflict: this resource changed on the server. Reload (Ctrl+R), then reapply your changes.'
          : error instanceof Error
            ? error.message
            : String(error),
      );
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  function insertSpaces() {
    const element = textarea.current;
    if (!element) return;
    const { selectionStart: start, selectionEnd: end } = element;
    setText(text.slice(0, start) + '  ' + text.slice(end));
    requestAnimationFrame(() => element.setSelectionRange(start + 2, start + 2));
  }

  function handleKey(event: KeyboardEvent<HTMLDivElement>) {
    if (!host.active) return;
    const modified = event.ctrlKey || event.metaKey;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      void cancel();
    } else if (modified && event.key.toLowerCase() === 's') {
      event.preventDefault();
      void save();
    } else if (modified && event.key.toLowerCase() === 'r') {
      event.preventDefault();
      void reload();
    } else if (event.key === 'Tab' && event.target === textarea.current) {
      event.preventDefault();
      insertSpaces();
    }
  }

  useViewKeys([
    ...(canEdit ? [{ key: 'ctrl+s', label: 'Save', fn: save }] : []),
    { key: 'ctrl+r', label: 'Reload', fn: reload },
    { key: 'esc', label: 'Cancel', fn: cancel },
  ]);

  return (
    <Frame
      title={
        <>
          <span className="t-kind">Edit</span>({objectViewName(app.byGvr(spec.gvr)?.kind ?? spec.gvr, spec)})
          {dirty ? ' *' : ''}
        </>
      }
    >
      <div
        data-capture-keys
        className="edit-view"
        onKeyDown={handleKey}
        style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}
      >
        {error && (
          <div className="err" role="alert">
            {error}
          </div>
        )}
        {!canEdit && <div className="err">Permission denied: this resource is read-only.</div>}
        {busy && <div className="dim">Saving…</div>}
        {loading ? (
          <div className="dim">Loading…</div>
        ) : (
          <textarea
            ref={textarea}
            aria-label="Resource YAML"
            spellCheck={false}
            value={text}
            readOnly={busy || !canEdit}
            onChange={(event) => setText(event.target.value)}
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
