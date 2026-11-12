import type { ViewSpec } from '../types';
import TextPane from '../components/TextPane';

// TODO: implemented by feature agent
export default function YamlView({ spec }: { spec: Extract<ViewSpec, { kind: 'yaml' }> }) {
  return <TextPane title={<b className="t-kind">YamlView</b>} text={'Not implemented yet\n' + JSON.stringify(spec, null, 2)} />;
}
