import type { ViewSpec } from '../types';
import TextPane from '../components/TextPane';

// TODO: implemented by feature agent
export default function ContainersView({ spec }: { spec: Extract<ViewSpec, { kind: 'containers' }> }) {
  return <TextPane title={<b className="t-kind">ContainersView</b>} text={'Not implemented yet\n' + JSON.stringify(spec, null, 2)} />;
}
