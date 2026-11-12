import { useEffect, useState } from 'react';
import { api } from '../api';
import { useApp } from '../appContext';
import { useViewKeys } from '../keys';
import Frame from '../components/Frame';

interface Ctx {
  name: string;
  cluster: string;
  user: string;
  namespace?: string;
}

export default function ContextsView() {
  const app = useApp();
  const [ctxs, setCtxs] = useState<Ctx[]>([]);
  const [cursor, setCursor] = useState(0);
  useEffect(() => {
    api<{ contexts: Ctx[] }>('api/contexts').then((c) => {
      setCtxs(c.contexts);
      const i = c.contexts.findIndex((x) => x.name === app.ctx);
      if (i >= 0) setCursor(i);
    });
  }, [app.ctx]);
  const move = (d: number) => setCursor((c) => Math.max(0, Math.min(ctxs.length - 1, c + d)));
  const use = () => ctxs[cursor] && app.switchContext(ctxs[cursor].name);
  useViewKeys([
    { key: 'enter', label: 'Use', fn: use },
    { key: 'j', label: 'Down', hidden: true, fn: () => move(1) },
    { key: 'down', label: 'Down', hidden: true, fn: () => move(1) },
    { key: 'k', label: 'Up', hidden: true, fn: () => move(-1) },
    { key: 'up', label: 'Up', hidden: true, fn: () => move(-1) },
  ]);
  return (
    <Frame
      title={
        <>
          <span className="t-kind">Contexts</span>[<span className="t-count">{ctxs.length}</span>]
        </>
      }
    >
      <div className="table-wrap">
        <table className="rtable">
          <thead>
            <tr>
              <th>NAME</th>
              <th>CLUSTER</th>
              <th>AUTHINFO</th>
              <th>NAMESPACE</th>
            </tr>
          </thead>
          <tbody>
            {ctxs.map((c, i) => (
              <tr
                key={c.name}
                className={`st-ok ${i === cursor ? 'cursor' : ''}`}
                onClick={() => setCursor(i)}
                onDoubleClick={() => app.switchContext(c.name)}
              >
                <td>
                  {c.name}
                  {c.name === app.ctx ? '(*)' : ''}
                </td>
                <td>{c.cluster}</td>
                <td>{c.user}</td>
                <td>{c.namespace ?? ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Frame>
  );
}
