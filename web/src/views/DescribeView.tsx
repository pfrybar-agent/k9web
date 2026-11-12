import type { ViewSpec } from '../types';
import TextPane from '../components/TextPane';

// TODO: implemented by feature agent
export default function DescribeView({ spec }: { spec: Extract<ViewSpec, { kind: 'describe' }> }) {
  return <TextPane title={<b className="t-kind">DescribeView</b>} text={'Not implemented yet\n' + JSON.stringify(spec, null, 2)} />;
}
