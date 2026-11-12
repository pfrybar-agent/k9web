import type { AppApi, Binding } from '../types';
import { keyLabel } from '../keys';

const LOGO = [
  ' _    ___               _    ',
  '| |__/ _ \\__ __ _____ | |__ ',
  "| / /\\_, /\\ V  V / -_)| '_ \\",
  '|_\\_\\ /_/  \\_/\\_/\\___||_.__/',
];

export const VERSION = '0.1.0';

export default function Header({
  app,
  bindings,
  namespaceBindings = false,
}: {
  app: AppApi;
  bindings: Binding[];
  namespaceBindings?: boolean;
}) {
  const i = app.info;
  const pct = (v: number | null | undefined) => (v === null || v === undefined ? 'n/a' : `${v}%`);
  const nsKeys = bindings.filter((b) => namespaceBindings && /^[0-9]$/.test(b.key) && !b.hidden);
  const hints = bindings.filter((b) => !b.hidden && !(namespaceBindings && /^[0-9]$/.test(b.key)));
  // Split hints into columns of 6 like k9s
  const cols: Binding[][] = [];
  for (let k = 0; k < hints.length; k += 6) cols.push(hints.slice(k, k + 6));
  return (
    <div className="header">
      <div className="info">
        <div>
          <span className="lbl">Context:</span> <span className="val">{i?.context ?? app.ctx}</span>
        </div>
        <div>
          <span className="lbl">Cluster:</span> <span className="val">{i?.cluster ?? '…'}</span>
        </div>
        <div>
          <span className="lbl">User:</span> <span className="val">{i?.user ?? '…'}</span>
        </div>
        <div>
          <span className="lbl">K9web Rev:</span> <span className="val">v{VERSION}</span>
        </div>
        <div>
          <span className="lbl">K8s Rev:</span> <span className="val">{i?.k8sVersion ?? '…'}</span>
        </div>
        <div>
          <span className="lbl">CPU:</span>{' '}
          <span className={`val ${(i?.cpu ?? 0) > 80 ? 'hot' : ''}`}>{pct(i?.cpu)}</span>
        </div>
        <div>
          <span className="lbl">MEM:</span>{' '}
          <span className={`val ${(i?.mem ?? 0) > 80 ? 'hot' : ''}`}>{pct(i?.mem)}</span>
        </div>
      </div>
      {nsKeys.length > 0 && (
        <div className="hints ns">
          {nsKeys.map((b) => (
            <div key={b.key} className="hint" onClick={b.fn}>
              <span className="key ns">{keyLabel(b.key)}</span> <span className="lbl">{b.label}</span>
            </div>
          ))}
        </div>
      )}
      {cols.map((c, ci) => (
        <div key={ci} className="hints">
          {c.map((b) => (
            <div key={b.key} className="hint" onClick={b.fn} title={b.key}>
              <span className={`key ${b.danger ? 'danger' : ''}`}>{keyLabel(b.key)}</span>{' '}
              <span className="lbl">{b.label}</span>
            </div>
          ))}
        </div>
      ))}
      <pre className="logo">{LOGO.join('\n')}</pre>
    </div>
  );
}
