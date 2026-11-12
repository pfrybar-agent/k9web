import type { ApiResource, AppApi, Row, RowAction } from '../types';
import { api, k8sPath } from '../api';

const is = (res: ApiResource, gvr: string) => res.gvr === gvr;

function rowNamespace(res: ApiResource, row: Row): string | undefined {
  if (!res.namespaced) return undefined;
  if (!row.namespace || row.namespace === 'all') throw new Error('Resource namespace is missing');
  return row.namespace;
}
function decodeSecretValue(value: unknown): string {
  try {
    const bytes = Uint8Array.from(atob(String(value)), (char) => char.charCodeAt(0));
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return String(value);
  }
}

const endpoint = (app: AppApi, action: string) => `api/c/${encodeURIComponent(app.ctx)}/action/${action}`;
async function mutate(app: AppApi, action: string, res: ApiResource, row: Row, extra: Record<string, unknown> = {}) {
  return api(endpoint(app, action), {
    method: 'POST',
    body: { gvr: res.gvr, ns: rowNamespace(res, row), name: row.name, ...extra },
  });
}
async function del(app: AppApi, res: ApiResource, row: Row, kill = false) {
  const q = new URLSearchParams();
  q.set('propagationPolicy', 'Background');
  if (kill) q.set('gracePeriodSeconds', '0');
  await api(k8sPath(app.ctx, res.gvr, rowNamespace(res, row), row.name) + `?${q}`, { method: 'DELETE' });
}
const actions: RowAction[] = [
  {
    key: 'ctrl+d',
    label: 'Delete',
    danger: true,
    when: (r) => r.verbs.includes('delete'),
    run: async (app, res, rows) => {
      if (!rows.length) return;
      const names = rows.map((r) => r.name);
      if (
        !(await app.confirm(`Delete ${names.length} ${res.name}?\n${names.join('\n')}`, {
          danger: true,
          title: 'Delete',
        }))
      )
        return;
      for (const r of rows) await del(app, res, r);
      app.flash(`Delete resource(s) ${res.name}/${names.join(', ')} successful`);
    },
  },
  {
    key: 'ctrl+k',
    label: 'Kill',
    danger: true,
    when: (r) => is(r, 'v1/pods') && r.verbs.includes('delete'),
    run: async (app, res, rows) => {
      if (!rows.length) return;
      if (
        !(await app.confirm(`Force delete ${rows.map((r) => r.name).join(', ')}?`, { danger: true, title: 'Kill Pod' }))
      )
        return;
      for (const r of rows) await del(app, res, r, true);
      app.flash(`Kill resource(s) ${res.name}/${rows.map((r) => r.name).join(', ')} successful`);
    },
  },
  {
    key: 's',
    label: 'Scale',
    when: (r) =>
      ['apps/v1/deployments', 'apps/v1/statefulsets', 'apps/v1/replicasets'].includes(r.gvr) &&
      r.verbs.includes('patch'),
    run: async (app, res, rows) => {
      const r = rows[0];
      if (!r) return;
      const n = await app.input(`Replicas for ${r.name}`, String(r.object?.spec?.replicas ?? 1), { title: 'Scale' });
      if (n === null) return;
      const count = Number(n);
      if (!n.trim() || !Number.isSafeInteger(count) || count < 0) {
        app.flash('Replicas must be a non-negative integer', 'error');
        return;
      }
      await mutate(app, 'scale', res, r, { replicas: count });
      app.flash(`Scale resource ${res.name}/${r.name} successful`);
    },
  },
  {
    key: 'r',
    label: 'Restart',
    when: (r) =>
      ['apps/v1/deployments', 'apps/v1/statefulsets', 'apps/v1/daemonsets'].includes(r.gvr) &&
      r.verbs.includes('patch'),
    run: async (app, res, rows) => {
      if (!rows.length) return;
      if (!(await app.confirm(`Restart ${rows.map((r) => r.name).join(', ')}?`, { title: 'Restart' }))) return;
      for (const r of rows) await mutate(app, 'restart', res, r);
      app.flash(`Restart resource(s) ${res.name}/${rows.map((r) => r.name).join(', ')} successful`);
    },
  },
  {
    key: 'x',
    label: 'Decode',
    when: (r) => is(r, 'v1/secrets') && r.verbs.includes('get'),
    run: (app, _res, rows) => {
      const r = rows[0];
      if (!r) return;
      const data = r.object?.data ?? {};
      const decoded = Object.entries(data)
        .map(([key, value]) => `${key}: ${decodeSecretValue(value)}`)
        .join('\n');
      app.push({
        kind: 'text',
        title: `Secret(${r.namespace ?? '<cluster>'}/${r.name})`,
        text: decoded || '(empty secret)',
      });
    },
  },
  {
    key: 'c',
    label: 'Cordon',
    when: (r) => is(r, 'v1/nodes') && r.verbs.includes('patch'),
    run: async (app, res, rows) => {
      for (const r of rows) await mutate(app, 'cordon', res, r);
      app.flash(`Cordon resource(s) nodes/${rows.map((r) => r.name).join(', ')} successful`);
    },
  },
  {
    key: 'u',
    label: 'Uncordon',
    when: (r) => is(r, 'v1/nodes') && r.verbs.includes('patch'),
    run: async (app, res, rows) => {
      for (const r of rows) await mutate(app, 'uncordon', res, r);
      app.flash(`Uncordon resource(s) nodes/${rows.map((r) => r.name).join(', ')} successful`);
    },
  },
  {
    key: 'r',
    label: 'Drain',
    danger: true,
    when: (r) => is(r, 'v1/nodes') && r.verbs.includes('patch'),
    run: async (app, res, rows) => {
      if (!rows.length) return;
      if (
        !(await app.confirm(`Drain node(s) ${rows.map((r) => r.name).join(', ')}?`, { danger: true, title: 'Drain' }))
      )
        return;
      const results: { summary: string; failed: number }[] = [];
      for (const row of rows) results.push(await mutate(app, 'drain', res, row));
      app.flash(
        results.map((result) => result.summary).join('; '),
        results.some((result) => result.failed > 0) ? 'warn' : 'info',
      );
    },
  },
  {
    key: 't',
    label: 'Trigger',
    when: (r) => is(r, 'batch/v1/cronjobs') && r.verbs.includes('get') && r.verbs.includes('create'),
    run: async (app, res, rows) => {
      for (const r of rows) await mutate(app, 'trigger', res, r);
      app.flash(`Trigger resource(s) cronjobs/${rows.map((r) => r.name).join(', ')} successful`);
    },
  },
  {
    key: 'ctrl+s',
    label: 'Suspend/Resume',
    when: (r) => is(r, 'batch/v1/cronjobs') && r.verbs.includes('patch'),
    run: async (app, res, rows) => {
      for (const r of rows) await mutate(app, 'suspend', res, r);
      app.flash(`Toggle suspend resource(s) cronjobs/${rows.map((r) => r.name).join(', ')} successful`);
    },
  },
  {
    key: 'u',
    label: 'Use',
    when: (r) => is(r, 'v1/namespaces'),
    run: (app, _res, rows) => {
      const r = rows[0];
      if (r) {
        app.setNs(r.name);
        app.flash(`Using namespace ${r.name}`);
      }
    },
  },
];
export default actions;
