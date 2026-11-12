import type { AppApi, ApiResource, RowAction, Row } from '../types';
import { podContainers, defaultContainer, shellContainers } from '../containers';

const isPod = (res: ApiResource) => res.gvr === 'v1/pods';

/** Resources whose `spec.selector` (or `matchLabels`) identifies their pods. */
const SELECTOR_KINDS = new Set([
  'apps/v1/deployments',
  'apps/v1/statefulsets',
  'apps/v1/daemonsets',
  'apps/v1/replicasets',
  'batch/v1/jobs',
  'v1/services',
]);
const hasSelector = (res: ApiResource) => SELECTOR_KINDS.has(res.gvr);

function selectorOf(obj: any): string {
  const sel = obj?.spec?.selector;
  const labels: Record<string, string> = sel?.matchLabels ?? (sel && !sel.matchExpressions ? sel : {});
  const parts = Object.entries(labels).map(([k, v]) => `${k}=${v}`);
  for (const e of sel?.matchExpressions ?? []) {
    const vals = (e.values ?? []).join(',');
    if (e.operator === 'In') parts.push(`${e.key} in (${vals})`);
    else if (e.operator === 'NotIn') parts.push(`${e.key} notin (${vals})`);
    else if (e.operator === 'Exists') parts.push(e.key);
    else if (e.operator === 'DoesNotExist') parts.push(`!${e.key}`);
  }
  return parts.join(',');
}

/** k9s bypasses the shell picker only for an annotation or one eligible container. */
async function pickContainer(app: AppApi, row: Row): Promise<string | null> {
  const preferred = defaultContainer(row.object);
  if (preferred) return preferred;
  const names = shellContainers(row.object).map((c) => c.name);
  if (names.length <= 1) return names[0] ?? null;
  const c = await app.input(`Container (${names.join(', ')})`, names[0], { title: 'Select container' });
  if (c === null) return null;
  const pick = c.trim() || names[0];
  if (!names.includes(pick)) {
    app.flash(`Unknown container ${pick}`, 'error');
    return null;
  }
  return pick;
}

const logs = (previous: boolean) => (app: AppApi, _res: ApiResource, rows: Row[]) => {
  const row = rows[0];
  if (!row) return;
  const containers = podContainers(row.object);
  const container = defaultContainer(row.object) ?? (containers.length === 1 ? containers[0].name : undefined);
  app.push({
    kind: 'logs',
    ns: row.namespace ?? app.ns,
    pod: row.name,
    container,
    allContainers: !container,
    previous,
  });
};

const actions: RowAction[] = [
  { key: 'l', label: 'Logs', when: isPod, run: logs(false) },
  { key: 'p', label: 'Logs Previous', when: isPod, run: logs(true) },
  {
    key: 's',
    label: 'Shell',
    when: isPod,
    run: async (app, _res, rows) => {
      const row = rows[0];
      if (!row) return;
      const container = await pickContainer(app, row);
      if (container) app.push({ kind: 'shell', ns: row.namespace ?? app.ns, pod: row.name, container });
    },
  },
  {
    key: 'l',
    label: 'Logs',
    when: hasSelector,
    run: (app, res, rows) => {
      const row = rows[0];
      if (!row) return;
      const labelSelector = selectorOf(row.object);
      if (!labelSelector) return app.flash(`${row.name} has no pod selector`, 'warn');
      app.push({
        kind: 'logs',
        ns: row.namespace ?? app.ns,
        pod: row.name,
        labelSelector,
        title: `${res.singular || res.kind.toLowerCase()}/${row.name}`,
      });
    },
  },
];
export default actions;
