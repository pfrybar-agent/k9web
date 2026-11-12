import type { Binding } from '../types';
import { keyLabel } from '../keys';

const GENERAL: [string, string][] = [
  [':', 'Command mode'],
  ['/', 'Filter current view'],
  ['?', 'Help'],
  ['esc', 'Back / clear filter'],
  ['tab', 'Autocomplete command'],
  ['ctrl-a', 'Resource aliases'],
];
const NAV: [string, string][] = [
  ['j / down', 'Down'],
  ['k / up', 'Up'],
  ['g / home', 'Top'],
  ['shift-g / end', 'Bottom'],
  ['ctrl-f / pgdn', 'Page down'],
  ['ctrl-b / pgup', 'Page up'],
];
const NAV_KEYS = new Set(['j', 'down', 'k', 'up', 'g', 'home', 'shift+g', 'end', 'ctrl+f', 'pgdn', 'ctrl+b', 'pgup']);
const COMMANDS: [string, string][] = [
  [':pods', 'Pods in current namespace'],
  [':deploy kube-system', 'Deployments in kube-system'],
  [':svc -l app=x', 'Services by label'],
  [':po -n demo /!fail', 'Namespace and inverse filter'],
  [':po -f ngx', 'Fuzzy filter'],
  [':ns demo', 'Switch namespace and show pods'],
  [':po @context', 'Resource in another context'],
  [':xray deploy', 'Deployment dependency tree'],
  [':xray svc demo', 'Service → pod dependencies'],
  [':pulses / :pu', 'Cluster health dashboard'],
  [':aliases', 'All resource aliases'],
  [':ctx', 'Switch Kubernetes context'],
];

export default function Help({ bindings, onClose }: { bindings: Binding[]; onClose: () => void }) {
  const seen = new Set<string>([':', '/', '?', 'esc', 'ctrl+a']);
  const resourceBindings = bindings.filter((binding) => {
    if (NAV_KEYS.has(binding.key) || seen.has(binding.key)) return false;
    seen.add(binding.key);
    return true;
  });
  return (
    <div className="help" onClick={onClose}>
      <div className="help-col">
        <h3>RESOURCE</h3>
        {resourceBindings.map((b) => (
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
        <h3 style={{ marginTop: '1.5em' }}>COMMANDS</h3>
        {COMMANDS.map(([command, label]) => (
          <div key={command}>
            <span className="key">{command}</span> {label}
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
