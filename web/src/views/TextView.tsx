import type { ViewSpec } from '../types';
import TextPane from '../components/TextPane';

export default function TextView({ spec }: { spec: Extract<ViewSpec, { kind: 'text' }> }) {
  return <TextPane title={<b className="t-kind">{spec.title}</b>} text={spec.text} />;
}
