// "Enter" drill-down behaviour per resource, k9s style.
import type { ApiResource, AppApi, Row } from '../types';

export function selectorToString(sel?: Record<string, string>): string | undefined {
  if (!sel || !Object.keys(sel).length) return undefined;
  return Object.entries(sel)
    .map(([k, v]) => `${k}=${v}`)
    .join(',');
}

function labelSelectorOf(o: any): string | undefined {
  const s = o?.spec?.selector;
  if (!s) return undefined;
  if (s.matchLabels || s.matchExpressions) {
    const parts: string[] = [];
    for (const [k, v] of Object.entries(s.matchLabels ?? {})) parts.push(`${k}=${v}`);
    for (const e of s.matchExpressions ?? []) {
      if (e.operator === 'In') parts.push(`${e.key} in (${e.values.join(',')})`);
      else if (e.operator === 'NotIn') parts.push(`${e.key} notin (${e.values.join(',')})`);
      else if (e.operator === 'Exists') parts.push(e.key);
      else if (e.operator === 'DoesNotExist') parts.push(`!${e.key}`);
    }
    return parts.join(',') || undefined;
  }
  return selectorToString(s); // services / RCs: plain map
}

export function drill(app: AppApi, res: ApiResource, row: Row) {
  const o = row.object;
  const short = `${res.singular}/${row.name}`;
  switch (res.gvr) {
    case 'v1/namespaces':
      app.setNs(row.name);
      app.push({ kind: 'table', gvr: 'v1/pods', ns: row.name });
      return;
    case 'v1/pods':
      app.push({ kind: 'containers', ns: row.namespace!, pod: row.name });
      return;
    case 'apps/v1/deployments':
    case 'apps/v1/statefulsets':
    case 'apps/v1/daemonsets':
    case 'apps/v1/replicasets':
    case 'batch/v1/jobs':
    case 'v1/replicationcontrollers':
    case 'v1/services': {
      const sel = labelSelectorOf(o);
      if (!sel) {
        app.flash(`${short} has no selector`, 'warn');
        return;
      }
      app.push({ kind: 'table', gvr: 'v1/pods', ns: row.namespace, labelSelector: sel, title: short });
      return;
    }
    case 'v1/nodes':
      app.push({ kind: 'table', gvr: 'v1/pods', ns: 'all', fieldSelector: `spec.nodeName=${row.name}`, title: short });
      return;
    case 'batch/v1/cronjobs':
      app.push({ kind: 'table', gvr: 'batch/v1/jobs', ns: row.namespace, ownerUid: row.uid, title: short });
      return;
    case 'apiextensions.k8s.io/v1/customresourcedefinitions': {
      const v = o.spec.versions?.find((x: any) => x.storage)?.name ?? o.spec.versions?.[0]?.name;
      const gvr = `${o.spec.group}/${v}/${o.spec.names.plural}`;
      if (!app.byGvr(gvr)) {
        app.flash(`resource ${gvr} not served`, 'warn');
        return;
      }
      app.push({ kind: 'table', gvr });
      return;
    }
    default:
      app.push({ kind: 'describe', gvr: res.gvr, ns: row.namespace, name: row.name });
  }
}
