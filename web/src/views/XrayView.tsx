import { useMemo, useState } from 'react';
import { useApp } from '../appContext';
import Frame from '../components/Frame';
import { useViewHost, useViewKeys } from '../keys';
import type { Binding, ViewSpec } from '../types';
import { useListCursor, useSnapshot } from './overviewUtils';
import './overviews.css';

interface TreeNode {
  id: string;
  name: string;
  kind: string;
  gvr: string;
  ns?: string;
  status: string;
  detail: string;
  pod?: string;
  container?: string;
  children: TreeNode[];
}
interface XrayData {
  roots: TreeNode[];
  warnings: string[];
}
interface TreeRow {
  node: TreeNode;
  prefix: string;
  parent?: string;
}

export default function XrayView({ spec }: { spec: Extract<ViewSpec, { kind: 'xray' }> }) {
  const app = useApp();
  const host = useViewHost();
  const ns = spec.ns ?? app.ns;
  const query = new URLSearchParams({ gvr: spec.gvr, ns });
  const { data, error } = useSnapshot<XrayData>(`api/c/${encodeURIComponent(app.ctx)}/xray?${query}`, host.active);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const rows = useMemo(() => {
    const out: TreeRow[] = [];
    const filter = host.filter.toLowerCase();
    function prune(nodes: TreeNode[]): TreeNode[] {
      return nodes.flatMap((node) => {
        if (`${node.kind} ${node.ns ?? ''} ${node.name} ${node.detail}`.toLowerCase().includes(filter)) return [node];
        const children = prune(node.children);
        return children.length ? [{ ...node, children }] : [];
      });
    }
    function walk(nodes: TreeNode[], prefix = '', parent?: string) {
      nodes.forEach((node, i) => {
        const last = i === nodes.length - 1;
        out.push({ node, prefix: prefix + (parent ? (last ? '└─ ' : '├─ ') : ''), parent });
        if (filter || !collapsed.has(node.id))
          walk(node.children, prefix + (parent ? (last ? '   ' : '│  ') : ''), node.id);
      });
    }
    walk(filter ? prune(data?.roots ?? []) : (data?.roots ?? []));
    return out;
  }, [data, collapsed, host.filter]);
  const nav = useListCursor(rows.map((r) => r.node.id));
  const current = rows[nav.cursor]?.node;
  const toggle = (node?: TreeNode) => {
    if (!node?.children.length) return;
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (next.has(node.id)) next.delete(node.id);
      else next.add(node.id);
      return next;
    });
  };
  const inspect = (kind: 'describe' | 'yaml') => {
    if (current)
      app.push({ kind, gvr: current.gvr, ns: current.ns, name: current.container ? current.pod! : current.name });
  };
  const bindings: Binding[] = [
    { key: 'enter', label: 'Expand/Collapse', fn: () => toggle(current) },
    { key: 'space', label: 'Expand/Collapse', hidden: true, fn: () => toggle(current) },
    { key: 'd', label: 'Describe', fn: () => inspect('describe') },
    { key: 'y', label: 'YAML', fn: () => inspect('yaml') },
    {
      key: 'right',
      label: 'Expand',
      hidden: true,
      fn: () => {
        if (current && collapsed.has(current.id)) toggle(current);
        else if (current?.children.length) nav.select(nav.cursor + 1);
      },
    },
    {
      key: 'left',
      label: 'Collapse/Parent',
      hidden: true,
      fn: () => {
        if (current?.children.length && !collapsed.has(current.id)) toggle(current);
        else {
          const parent = rows[nav.cursor]?.parent;
          const i = rows.findIndex((r) => r.node.id === parent);
          if (i >= 0) nav.select(i);
        }
      },
    },
    ...nav.bindings,
  ];
  if (current?.pod && current.ns) {
    const target = { ns: current.ns, pod: current.pod, container: current.container };
    bindings.splice(
      4,
      0,
      { key: 'l', label: 'Logs', fn: () => app.push({ kind: 'logs', ...target }) },
      { key: 's', label: 'Shell', fn: () => app.push({ kind: 'shell', ...target }) },
    );
  }
  useViewKeys(bindings);
  return (
    <Frame
      title={
        <>
          <span className="t-kind">Xray</span>(
          <span className="t-ns">
            {app.byGvr(spec.gvr)?.name ?? spec.gvr}:{ns}
          </span>
          )[<span className="t-count">{data?.roots.length ?? 0}</span>]
          {host.filter && <span className="t-filter"> &lt;/{host.filter}&gt;</span>}
        </>
      }
    >
      <div className="table-wrap" ref={nav.scroller}>
        {error && <div className="err">{error}</div>}
        {data?.warnings.map((w) => (
          <div className="err" key={w}>
            {w}
          </div>
        ))}
        {!data && !error && <div className="dim">Loading dependency tree…</div>}
        {data && !rows.length && <div className="dim">No matching resources.</div>}
        <table className="rtable xray-table">
          <thead>
            <tr>
              <th>RESOURCE TREE</th>
              <th>NAMESPACE</th>
              <th>STATUS</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ node, prefix }, i) => (
              <tr
                key={node.id}
                data-row={i}
                className={`st-${node.status} ${i === nav.cursor ? 'cursor' : ''}`}
                onClick={() => nav.select(i)}
                onDoubleClick={() => toggle(node)}
              >
                <td>
                  <span className="tree-prefix">{prefix}</span>
                  <button
                    className="tree-toggle"
                    aria-label={`${collapsed.has(node.id) ? 'Expand' : 'Collapse'} ${node.name}`}
                    disabled={!node.children.length}
                    onClick={(e) => {
                      e.stopPropagation();
                      nav.select(i);
                      toggle(node);
                    }}
                  >
                    {node.children.length ? (collapsed.has(node.id) && !host.filter ? '▸' : '▾') : '·'}
                  </button>{' '}
                  {node.kind}/{node.name}
                </td>
                <td>{node.ns ?? '—'}</td>
                <td>{node.detail || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Frame>
  );
}
