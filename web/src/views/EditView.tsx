import type { ViewSpec } from '../types';
import TextPane from '../components/TextPane';

// TODO: implemented by feature agent
export default function EditView({ spec }: { spec: Extract<ViewSpec, { kind: 'edit' }> }) {
  return <TextPane title={<b className="t-kind">EditView</b>} text={'Not implemented yet\n' + JSON.stringify(spec, null, 2)} />;
}
