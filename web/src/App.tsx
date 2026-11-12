import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, resolveAlias } from './api';
import { parseCommand, type Command } from './command';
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
  const r = (res && resolveAlias(resources, res)) || resolveAlias(resources, 'pods');
  if (!r) throw new Error('Pods are not available in this context');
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
  const contextLoad = useRef<{ generation: number; controller?: AbortController }>({ generation: 0 });
  const infoGeneration = useRef(0);
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;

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

  const setNs = useCallback((n: string) => {
    setNsState(n);
    if (ctxRef.current) LS.set(`ns.${ctxRef.current}`, n);
    if (n !== 'all')
      setRecentNs((prev) => {
        const next = [n, ...prev.filter((x) => x !== n)].slice(0, 9);
        LS.set('recentNs', JSON.stringify(next));
        return next;
      });
  }, []);

  const push = useCallback((v: ViewSpec) => setStack((s) => [...s, { id: nextId++, spec: v, filter: '' }]), []);
  const pop = useCallback(() => setStack((s) => (s.length > 1 ? s.slice(0, -1) : s)), []);
  const reset = useCallback((v: ViewSpec) => setStack([{ id: nextId++, spec: v, filter: '' }]), []);

  // A context is committed only after validation and discovery succeed. Failed or
  // superseded requests never change the stack, hash, namespace or saved context.
  const changeContext = useCallback(
    async (
      c: string,
      prepare?: (resources: ApiResource[]) => { spec: ViewSpec; filter: string; namespace?: string },
    ) => {
      contextLoad.current.controller?.abort();
      const controller = new AbortController();
      const generation = ++contextLoad.current.generation;
      contextLoad.current.controller = controller;
      const current = () => !controller.signal.aborted && generation === contextLoad.current.generation;
      try {
        const contexts = await api<{ contexts: { name: string }[] }>('api/contexts', { signal: controller.signal });
        if (!contexts.contexts.some((entry) => entry.name === c)) throw new Error(`Unknown context: ${c}`);
        const [discovered, cluster] = await Promise.all([
          api<ApiResource[]>(`api/c/${encodeURIComponent(c)}/resources`, { signal: controller.signal }),
          api<ClusterInfo>(`api/c/${encodeURIComponent(c)}/info`, { signal: controller.signal }),
        ]);
        if (!current()) return;
        const root = prepare?.(discovered) ?? { spec: rootFromHash('pods', discovered), filter: '' };
        const namespace = root.namespace ?? LS.get(`ns.${c}`) ?? cluster.namespace ?? 'default';
        infoGeneration.current++;
        ctxRef.current = c;
        setCtx(c);
        setInfo(cluster);
        setResources(discovered);
        setNs(namespace);
        setStack([{ id: nextId++, spec: root.spec, filter: root.filter }]);
        setBindings({});
        LS.set('ctx', c);
        flash(`Switched context to ${c}`);
      } catch (error: any) {
        if (current()) flash(`Context switch failed: ${error.message}`, 'error');
      }
    },
    [flash, setNs],
  );
  const switchContext = useCallback(
    (c: string) => {
      void changeContext(c);
    },
    [changeContext],
  );

  useEffect(() => {
    const controller = new AbortController();
    const generation = ++contextLoad.current.generation;
    contextLoad.current.controller = controller;
    const current = () => !controller.signal.aborted && generation === contextLoad.current.generation;
    async function boot() {
      try {
        const contexts = await api<{ current: string; contexts: { name: string }[] }>('api/contexts', {
          signal: controller.signal,
        });
        const hash = parseHash();
        const want = hash.ctx ?? LS.get('ctx') ?? contexts.current;
        const c = contexts.contexts.some((entry) => entry.name === want) ? want : contexts.current || '_';
        const [discovered, cluster] = await Promise.all([
          api<ApiResource[]>(`api/c/${encodeURIComponent(c)}/resources`, { signal: controller.signal }),
          api<ClusterInfo>(`api/c/${encodeURIComponent(c)}/info`, { signal: controller.signal }),
        ]);
        if (!current()) return;
        infoGeneration.current++;
        ctxRef.current = c;
        setCtx(c);
        setInfo(cluster);
        setResources(discovered);
        setNs(hash.ctx === c && hash.ns ? hash.ns : (LS.get(`ns.${c}`) ?? cluster.namespace ?? 'default'));
        setStack([{ id: nextId++, spec: rootFromHash(hash.res, discovered), filter: '' }]);
      } catch (error: any) {
        if (current()) setFatal(error.message);
      }
    }
    void boot();
    return () => {
      controller.abort();
      contextLoad.current.controller?.abort();
    };
  }, [setNs]);

  useEffect(() => {
    if (!ctx) return;
    const controller = new AbortController();
    const generation = ++infoGeneration.current;
    let timer: ReturnType<typeof setTimeout>;
    async function loadInfo() {
      try {
        const cluster = await api<ClusterInfo>(`api/c/${encodeURIComponent(ctx!)}/info`, { signal: controller.signal });
        if (!controller.signal.aborted && ctxRef.current === ctx && generation === infoGeneration.current)
          setInfo(cluster);
      } catch {
        /* Keep the last successful sample on transient failures. */
      }
      if (!controller.signal.aborted) timer = setTimeout(loadInfo, 15000);
    }
    timer = setTimeout(loadInfo, 15000);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [ctx, resources]);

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
      try {
        const command = parseCommand(raw);
        if (!command) return;
        const c = command.name;
        if (c === 'q' || c === 'quit' || c === 'q!') return flash('Close the tab to quit ;)');
        if (c === 'help' || c === '?') return setHelp(true);
        if (c === 'ctx' || c === 'context' || c === 'contexts') {
          if (command.context) return switchContext(command.context);
          return reset({ kind: 'contexts' });
        }
        if (c === 'aliases') return reset({ kind: 'aliases' });
        if (c === 'pulses' || c === 'pu') return reset({ kind: 'pulses' });
        const prepare = (discovered: ApiResource[]) => commandView(command, discovered);
        if (command.context) return void changeContext(command.context, prepare);
        const root = prepare(resources);
        if (root.namespace) setNs(root.namespace);
        setStack([{ id: nextId++, spec: root.spec, filter: root.filter }]);
      } catch (error: any) {
        flash(error.message, 'error');
      }
    },
    [resources, reset, flash, setNs, switchContext, changeContext],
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
      if (e.metaKey) return;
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

/** Resolve command scope before applying any of it. */
function commandView(
  command: Command,
  resources: ApiResource[],
): { spec: ViewSpec; filter: string; namespace?: string } {
  const { name, namespace, labelSelector, filter = '' } = command;
  if (name === 'xray') {
    const resource = resolveAlias(resources, command.topic ?? 'deploy');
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
    if (!resource || !supported.includes(resource.name) || labelSelector || filter)
      throw new Error('Usage: :xray <deploy|sts|ds|rs|job|cj|svc|po|ns> [namespace]');
    return { spec: { kind: 'xray', gvr: resource.gvr, ns: namespace }, filter, namespace };
  }
  const resource = resolveAlias(resources, name);
  if (!resource) throw new Error(`Unknown command or resource: ${name}`);
  if (resource.name === 'namespaces' && namespace) {
    const pods = resolveAlias(resources, 'pods');
    if (!pods) throw new Error('Pods are not available in this context');
    return { spec: { kind: 'table', gvr: pods.gvr, labelSelector }, filter, namespace };
  }
  if (namespace && !resource.namespaced)
    throw new Error(`${resource.kind} is cluster-scoped; namespace arguments are not supported`);
  return { spec: { kind: 'table', gvr: resource.gvr, labelSelector }, filter, namespace };
}
