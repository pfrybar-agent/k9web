import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, resolveAlias } from './api';
import { keyOf, ViewHost, type ViewHostCtx } from './keys';
import type { ApiResource, AppApi, Binding, ClusterInfo, FlashLevel, ViewSpec } from './types';
import { AppCtx } from './appContext';
import Header from './components/Header';
import Prompt from './components/Prompt';
import Modal, { type ModalState } from './components/Modal';
import Help from './components/Help';
import { renderView, viewTitle } from './views';

interface StackEntry {
  id: number;
  spec: ViewSpec;
  filter: string;
}

let nextId = 1;
const LS = {
  get(k: string) {
    try {
      return localStorage.getItem('k9web.' + k);
    } catch {
      return null;
    }
  },
  set(k: string, v: string) {
    try {
      localStorage.setItem('k9web.' + k, v);
    } catch {}
  },
};

/** Parse "#/ctx/ns/resource" */
function parseHash(): { ctx?: string; ns?: string; res?: string } {
  const p = location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
  return { ctx: p[0] || undefined, ns: p[1] || undefined, res: p[2] || undefined };
}

const ROOT_KINDS = ['pulses', 'aliases', 'contexts'] as const;

/** Root view for the hash's resource segment: "pods", "pulses", "xray:deployments", ... */
function rootFromHash(res: string | undefined, resources: ApiResource[]): ViewSpec {
  const kind = ROOT_KINDS.find((k) => k === res);
  if (kind) return { kind };
  if (res?.startsWith('xray:')) {
    const r = resolveAlias(resources, res.slice(5));
    if (r) return { kind: 'xray', gvr: r.gvr };
  }
  const r = (res && resolveAlias(resources, res)) || resolveAlias(resources, 'pods')!;
  return { kind: 'table', gvr: r.gvr };
}

export default function App() {
  const [ctx, setCtx] = useState<string | null>(null);
  const [ns, setNsState] = useState<string>('default');
  const [info, setInfo] = useState<ClusterInfo | null>(null);
  const [resources, setResources] = useState<ApiResource[]>([]);
  const [stack, setStack] = useState<StackEntry[]>([]);
  const [bindings, setBindings] = useState<Record<number, Binding[]>>({});
  const [prompt, setPrompt] = useState<null | 'cmd' | 'filter'>(null);
  const [modal, setModal] = useState<ModalState | null>(null);
  const [flashMsg, setFlashMsg] = useState<{ msg: string; level: FlashLevel; at: number } | null>(null);
  const [help, setHelp] = useState(false);
  const [recentNs, setRecentNs] = useState<string[]>(() => JSON.parse(LS.get('recentNs') ?? '["default"]'));
  const [fatal, setFatal] = useState<string | null>(null);

  const top = stack[stack.length - 1];

  // ---------- bootstrapping ----------
  useEffect(() => {
    api<{ current: string; contexts: { name: string }[] }>('api/contexts')
      .then((c) => {
        const h = parseHash();
        const want = h.ctx ?? LS.get('ctx') ?? c.current;
        setCtx(c.contexts.some((x) => x.name === want) ? want : c.current || '_');
      })
      .catch((e) => setFatal(String(e.message ?? e)));
  }, []);

  useEffect(() => {
    if (!ctx) return;
    let alive = true;
    setResources([]);
    setInfo(null);
    api<ApiResource[]>(`api/c/${encodeURIComponent(ctx)}/resources`)
      .then((r) => alive && setResources(r))
      .catch((e) => flash(`discovery failed: ${e.message}`, 'error'));
    const loadInfo = () =>
      api<ClusterInfo>(`api/c/${encodeURIComponent(ctx)}/info`)
        .then((i) => alive && setInfo(i))
        .catch(() => {});
    loadInfo();
    const t = setInterval(loadInfo, 15000);
    const h = parseHash();
    setNs(h.ctx === ctx && h.ns ? h.ns : (LS.get(`ns.${ctx}`) ?? 'default'));
    return () => {
      alive = false;
      clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx]);

  // initial root view once resources are known
  useEffect(() => {
    if (!resources.length || stack.length) return;
    setStack([{ id: nextId++, spec: rootFromHash(parseHash().res, resources), filter: '' }]);
  }, [resources, stack.length]);

  // keep URL hash in sync (root resource)
  useEffect(() => {
    if (!ctx || !stack.length) return;
    const root = stack[0].spec;
    const name = (gvr: string) => resources.find((r) => r.gvr === gvr)?.name ?? '';
    const res = root.kind === 'table' ? name(root.gvr) : root.kind === 'xray' ? `xray:${name(root.gvr)}` : root.kind;
    const h = `#/${encodeURIComponent(ctx)}/${encodeURIComponent(ns)}/${res ?? ''}`;
    if (location.hash !== h) history.replaceState(null, '', h);
  }, [ctx, ns, stack, resources]);

  // ---------- app api ----------
  const flashTimer = useRef<number | undefined>(undefined);
  const flash = useCallback((msg: string, level: FlashLevel = 'info') => {
    setFlashMsg({ msg, level, at: Date.now() });
    window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => setFlashMsg(null), level === 'error' ? 8000 : 4000);
  }, []);

  const setNs = useCallback(
    (n: string) => {
      setNsState(n);
      if (ctx) LS.set(`ns.${ctx}`, n);
      if (n !== 'all')
        setRecentNs((prev) => {
          const next = [n, ...prev.filter((x) => x !== n)].slice(0, 9);
          LS.set('recentNs', JSON.stringify(next));
          return next;
        });
    },
    [ctx],
  );

  const push = useCallback((v: ViewSpec) => setStack((s) => [...s, { id: nextId++, spec: v, filter: '' }]), []);
  const pop = useCallback(() => setStack((s) => (s.length > 1 ? s.slice(0, -1) : s)), []);
  const reset = useCallback((v: ViewSpec) => setStack([{ id: nextId++, spec: v, filter: '' }]), []);

  const switchContext = useCallback(
    (c: string) => {
      LS.set('ctx', c);
      setStack([]);
      setBindings({});
      history.replaceState(null, '', '#/' + encodeURIComponent(c));
      setCtx(c);
      flash(`Switched context to ${c}`);
    },
    [flash],
  );

  const confirm = useCallback(
    (msg: string, opts?: { danger?: boolean; title?: string }) =>
      new Promise<boolean>((resolve) =>
        setModal({ type: 'confirm', msg, title: opts?.title, danger: opts?.danger, resolve: (v) => resolve(!!v) }),
      ),
    [],
  );
  const input = useCallback(
    (msg: string, initial = '', opts?: { title?: string }) =>
      new Promise<string | null>((resolve) =>
        setModal({ type: 'input', msg, title: opts?.title, initial, resolve: (v) => resolve(v as string | null) }),
      ),
    [],
  );

  const app: AppApi = useMemo(
    () => ({
      ctx: ctx ?? '_',
      ns,
      setNs,
      recentNs,
      info,
      resources,
      findResource: (a) => resolveAlias(resources, a),
      byGvr: (g) => resources.find((r) => r.gvr === g),
      push,
      pop,
      reset,
      switchContext,
      flash,
      confirm,
      input,
    }),
    [ctx, ns, setNs, recentNs, info, resources, push, pop, reset, switchContext, flash, confirm, input],
  );

  // ---------- commands ----------
  const runCommand = useCallback(
    (raw: string) => {
      const parts = raw.trim().split(/\s+/).filter(Boolean);
      if (!parts.length) return;
      const [cmd, ...args] = parts;
      const c = cmd.toLowerCase();
      if (c === 'q' || c === 'quit' || c === 'q!') return flash('Close the tab to quit ;)');
      if (c === 'help' || c === '?') return setHelp(true);
      if (c === 'ctx' || c === 'context' || c === 'contexts') {
        if (args[0]) return switchContext(args[0]);
        return reset({ kind: 'contexts' });
      }
      if (c === 'aliases') return reset({ kind: 'aliases' });
      if (c === 'pulses' || c === 'pu') return reset({ kind: 'pulses' });
      if (c === 'xray') {
        const resource = resolveAlias(resources, args[0] ?? 'deploy');
        const supported = [
          'deployments',
          'statefulsets',
          'daemonsets',
          'replicasets',
          'jobs',
          'cronjobs',
          'services',
          'pods',
          'namespaces',
        ];
        if (!resource || !supported.includes(resource.name))
          return flash('Usage: :xray <deploy|sts|ds|rs|job|cj|svc|po|ns> [namespace]', 'error');
        if (args[1]) setNs(args[1] === '-A' ? 'all' : args[1]);
        return reset({ kind: 'xray', gvr: resource.gvr, ns: args[1] === '-A' ? 'all' : args[1] });
      }
      const r = resolveAlias(resources, c);
      if (!r) return flash(`Unknown command or resource: ${cmd}`, 'error');
      let labelSelector: string | undefined;
      for (let i = 0; i < args.length; i++) {
        if (args[i] === '-l' && args[i + 1]) labelSelector = args[++i];
        else if (args[i] === '-A' || args[i] === 'all') setNs('all');
        else if (r.namespaced) setNs(args[i]);
      }
      reset({ kind: 'table', gvr: r.gvr, labelSelector });
    },
    [resources, reset, flash, setNs, switchContext],
  );

  // ---------- keyboard ----------
  const register = useCallback((id: number, b: Binding[]) => setBindings((m) => ({ ...m, [id]: b })), []);
  // drop bindings for views no longer on the stack
  useEffect(() => {
    setBindings((m) => {
      const ids = new Set(stack.map((s) => s.id));
      const next: Record<number, Binding[]> = {};
      for (const k of Object.keys(m)) if (ids.has(+k)) next[+k] = m[+k];
      return next;
    });
  }, [stack]);

  const setFilterFor = useCallback(
    (id: number, f: string) => setStack((s) => s.map((e) => (e.id === id ? { ...e, filter: f } : e))),
    [],
  );

  const topBindings = (top && bindings[top.id]) || [];

  const keyState = useRef({ topBindings, top, prompt, modal, help, stackLen: stack.length });
  keyState.current = { topBindings, top, prompt, modal, help, stackLen: stack.length };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const st = keyState.current;
      if (st.modal || st.prompt) return; // handled by their own inputs
      const t = e.target as HTMLElement | null;
      if (t && (t.closest('[data-capture-keys]') || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable))
        return;
      const k = keyOf(e);
      if (st.help) {
        if (k === 'esc' || k === '?' || k === 'q') {
          setHelp(false);
          e.preventDefault();
        }
        return;
      }
      if (k === ':' || k === 'shift+:') {
        e.preventDefault();
        return setPrompt('cmd');
      }
      if (k === '/') {
        e.preventDefault();
        return setPrompt('filter');
      }
      if (k === '?' || k === 'shift+?') {
        e.preventDefault();
        return setHelp(true);
      }
      if (k === 'ctrl+a') {
        e.preventDefault();
        return push({ kind: 'aliases' });
      }
      const b = st.topBindings.find((b) => b.key === k);
      if (b) {
        e.preventDefault();
        b.fn();
        return;
      }
      if (k === 'esc') {
        e.preventDefault();
        if (st.top?.filter) setFilterFor(st.top.id, '');
        else pop();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pop, push, setFilterFor]);

  // ---------- render ----------
  if (fatal)
    return (
      <div className="fatal">
        <h2>k9web: cannot reach backend</h2>
        <pre>{fatal}</pre>
      </div>
    );

  const crumbs = stack.map((s) => viewTitle(s.spec, app));

  return (
    <AppCtx.Provider value={app}>
      <div className="app">
        <Header app={app} bindings={topBindings} namespaceBindings={top?.spec.kind === 'table'} />
        {prompt && (
          <Prompt
            mode={prompt}
            resources={resources}
            initial={prompt === 'filter' ? (top?.filter ?? '') : ''}
            onCancel={() => setPrompt(null)}
            onSubmit={(v) => {
              setPrompt(null);
              if (prompt === 'cmd') runCommand(v);
              else if (top) setFilterFor(top.id, v);
            }}
          />
        )}
        <div className="body">
          {stack.map((s, i) => {
            const active = i === stack.length - 1;
            const host: ViewHostCtx = {
              id: s.id,
              active: active && !prompt && !modal && !help,
              filter: s.filter,
              setFilter: (f) => setFilterFor(s.id, f),
              register,
            };
            return (
              <div key={`${ctx}-${s.id}`} className="view-slot" style={{ display: active ? 'flex' : 'none' }}>
                <ViewHost.Provider value={host}>{renderView(s.spec)}</ViewHost.Provider>
              </div>
            );
          })}
          {!stack.length && <div className="loading">Loading cluster resources…</div>}
          {help && <Help bindings={topBindings} onClose={() => setHelp(false)} />}
        </div>
        <div className="footer">
          <div className="crumbs">
            {crumbs.map((c, i) => (
              <span key={i} className={i === crumbs.length - 1 ? 'crumb active' : 'crumb'}>
                {c}
              </span>
            ))}
          </div>
          {flashMsg && <div className={`flash ${flashMsg.level}`}>{flashMsg.msg}</div>}
        </div>
        {modal && <Modal state={modal} onDone={() => setModal(null)} />}
      </div>
    </AppCtx.Provider>
  );
}
