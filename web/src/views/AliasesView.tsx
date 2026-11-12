import { useMemo } from 'react';
import { useApp } from '../appContext';
import Frame from '../components/Frame';
import { useViewHost, useViewKeys } from '../keys';
import { useListCursor } from './overviewUtils';

const EXTRA_ALIASES = ['dp', 'sec', 'secret', 'node', 'crds'];
export default function AliasesView() {
  const app = useApp();
  const host = useViewHost();
  const rows = useMemo(
    () =>
      app.resources
        .map((resource) => {
          const qualified = resource.group
            ? [`${resource.name}.${resource.group}`, `${resource.singular}.${resource.group}`]
            : [];
          const aliases = [
            ...new Set([
              ...resource.shortNames,
              resource.name,
              resource.singular,
              resource.kind.toLowerCase(),
              ...qualified,
              resource.gvr,
              ...EXTRA_ALIASES.filter((a) => app.findResource(a)?.gvr === resource.gvr),
            ]),
          ].filter(Boolean);
          return { resource, aliases };
        })
        .filter((row) =>
          `${row.resource.kind} ${row.aliases.join(' ')}`.toLowerCase().includes(host.filter.toLowerCase()),
        )
        .sort(
          (a, b) => a.resource.name.localeCompare(b.resource.name) || a.resource.group.localeCompare(b.resource.group),
        ),
    [app.resources, host.filter],
  );
  const nav = useListCursor(rows.map((r) => r.resource.gvr));
  const open = (i: number) => {
    const row = rows[i];
    if (row) app.reset({ kind: 'table', gvr: row.resource.gvr });
  };
  useViewKeys([{ key: 'enter', label: 'Open resource', fn: () => open(nav.cursor) }, ...nav.bindings]);
  return (
    <Frame
      title={
        <>
          <span className="t-kind">Aliases</span>[<span className="t-count">{rows.length}</span>]
          {host.filter && <span className="t-filter"> &lt;/{host.filter}&gt;</span>}
        </>
      }
    >
      <div className="table-wrap" ref={nav.scroller}>
        <table className="rtable">
          <thead>
            <tr>
              <th>RESOURCE</th>
              <th>GROUP</th>
              <th>ALIASES</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ resource, aliases }, i) => (
              <tr
                key={resource.gvr}
                data-row={i}
                className={`st-ok ${i === nav.cursor ? 'cursor' : ''}`}
                onClick={() => nav.select(i)}
                onDoubleClick={() => open(i)}
              >
                <td>{resource.name}</td>
                <td>{resource.group || 'core'}</td>
                <td style={{ maxWidth: 'none' }}>{aliases.join(', ')}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length && <div className="dim">No matching aliases.</div>}
      </div>
    </Frame>
  );
}
