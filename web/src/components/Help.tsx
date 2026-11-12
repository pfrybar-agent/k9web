import type { Binding } from '../types';
import { keyLabel } from '../keys';

const GENERAL: [string, string][] = [
  [':', 'Command mode (:pods, :deploy kube-system, :ctx, :svc -l app=x)'],
  ['/', 'Filter mode (regex, !inverse, -l label=selector)'],
  ['?', 'Help'],
  ['esc', 'Back / clear filter'],
  ['tab', 'Autocomplete command'],
];
const NAV: [string, string][] = [
  ['j / down', 'Down'],
  ['k / up', 'Up'],
  ['g / home', 'Top'],
  ['shift-g / end', 'Bottom'],
  ['ctrl-f / pgdn', 'Page down'],
  ['ctrl-b / pgup', 'Page up'],
  ['space', 'Mark row'],
  ['ctrl-\\', 'Clear marks'],
];

export default function Help({ bindings, onClose }: { bindings: Binding[]; onClose: () => void }) {
  return (
    <div className="help" onClick={onClose}>
      <div className="help-col">
        <h3>RESOURCE</h3>
        {bindings.map((b) => (
          <div key={b.key}>
            <span className={`key ${b.danger ? 'danger' : ''}`}>{keyLabel(b.key)}</span> {b.label}
          </div>
        ))}
      </div>
      <div className="help-col">
        <h3>GENERAL</h3>
        {GENERAL.map(([k, l]) => (
          <div key={k}>
            <span className="key">&lt;{k}&gt;</span> {l}
          </div>
        ))}
      </div>
      <div className="help-col">
        <h3>NAVIGATION</h3>
        {NAV.map(([k, l]) => (
          <div key={k}>
            <span className="key">&lt;{k}&gt;</span> {l}
          </div>
        ))}
      </div>
    </div>
  );
}
