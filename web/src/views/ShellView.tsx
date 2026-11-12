import type { ViewSpec } from '../types';
import TextPane from '../components/TextPane';

// TODO: implemented by feature agent
export default function ShellView({ spec }: { spec: Extract<ViewSpec, { kind: 'shell' }> }) {
  return <TextPane title={<b className="t-kind">ShellView</b>} text={'Not implemented yet\n' + JSON.stringify(spec, null, 2)} />;
}
