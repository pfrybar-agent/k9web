import type { ViewSpec } from '../types';
import TextPane from '../components/TextPane';

// TODO: implemented by feature agent
export default function LogsView({ spec }: { spec: Extract<ViewSpec, { kind: 'logs' }> }) {
  return <TextPane title={<b className="t-kind">LogsView</b>} text={'Not implemented yet\n' + JSON.stringify(spec, null, 2)} />;
}
