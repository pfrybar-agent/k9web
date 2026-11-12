import type { AppApi, ViewSpec } from '../types';
import TableView from './TableView';
import ContextsView from './ContextsView';
import TextView from './TextView';
import YamlView from './YamlView';
import DescribeView from './DescribeView';
import EditView from './EditView';
import ContainersView from './ContainersView';
import LogsView from './LogsView';
import ShellView from './ShellView';
import XrayView from './XrayView';
import PulsesView from './PulsesView';
import AliasesView from './AliasesView';

export function renderView(spec: ViewSpec) {
  switch (spec.kind) {
    case 'xray':
      return <XrayView spec={spec} />;
    case 'pulses':
      return <PulsesView />;
    case 'aliases':
      return <AliasesView />;
    case 'table':
      return <TableView spec={spec} />;
    case 'contexts':
      return <ContextsView />;
    case 'text':
      return <TextView spec={spec} />;
    case 'yaml':
      return <YamlView spec={spec} />;
    case 'describe':
      return <DescribeView spec={spec} />;
    case 'edit':
      return <EditView spec={spec} />;
    case 'containers':
      return <ContainersView spec={spec} />;
    case 'logs':
      return <LogsView spec={spec} />;
    case 'shell':
      return <ShellView spec={spec} />;
  }
}

/** Breadcrumb label for a view. */
export function viewTitle(spec: ViewSpec, app: AppApi): string {
  switch (spec.kind) {
    case 'table': {
      const r = app.byGvr(spec.gvr);
      return (r?.name ?? spec.gvr) + (spec.title ? ` (${spec.title})` : '');
    }
    case 'contexts':
      return 'contexts';
    case 'text':
      return spec.title;
    case 'containers':
      return `containers`;
    case 'logs':
      return `logs`;
    case 'shell':
      return `shell`;
    default:
      return spec.kind;
  }
}
