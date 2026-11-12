import type { ActionResult, ApiResource, AppApi, Row, RowAction } from '../types';
import { api, ApiError, k8sPath } from '../api';

const is = (res: ApiResource, gvr: string) => res.gvr === gvr;
const fqn = (row: Row) => [row.namespace, row.name].filter(Boolean).join('/');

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
  const q = new URLSearchParams({ propagationPolicy: 'Background' });
  if (kill) q.set('gracePeriodSeconds', '0');
  await api(k8sPath(app.ctx, res.gvr, rowNamespace(res, row), row.name) + `?${q}`, { method: 'DELETE' });
}

function failureReason(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 403) return 'forbidden';
    if (error.status === 404) return 'not found';
    if (error.status === 409) return 'conflict';
  }
  return error instanceof Error ? error.message : String(error);
}

/** Each target is independent: retain failed marks and always attempt the rest. */
async function batch(
  app: AppApi,
  res: ApiResource,
  rows: Row[],
  pastTense: string,
  operation: (row: Row) => Promise<unknown>,
): Promise<ActionResult> {
  const failed: Row[] = [];
  const reasons: string[] = [];
  for (const row of rows) {
    try {
      await operation(row);
    } catch (error) {
      failed.push(row);
      reasons.push(`${fqn(row)} (${failureReason(error)})`);
    }
  }
  app.flash(
    `${pastTense} ${rows.length - failed.length} of ${rows.length} ${res.name}${reasons.length ? `; failed: ${reasons.join(', ')}` : ''}`,
    failed.length ? 'warn' : 'info',
  );
  return { failed };
}

function selectionMessage(verb: string, res: ApiResource, rows: Row[]): string {
  return rows.length === 1
    ? `${verb} ${res.singular || res.name.replace(/s$/, '')} ${fqn(rows[0])}?`
    : `${verb} ${rows.length} ${res.name}?`;
}

const actions: RowAction[] = [
  {
    key: 'ctrl+d',
    label: 'Delete',
    danger: true,
    requires: [{ verb: 'delete' }],
    when: (r) => r.verbs.includes('delete'),
    run: async (app, res, rows) => {
      if (!rows.length) return;
      const message =
        rows.length === 1 ? `Delete ${res.name} ${fqn(rows[0])}?` : `Delete ${rows.length} marked ${res.name}?`;
      if (!(await app.confirm(message, { danger: true, title: 'Confirm Delete' }))) return { failed: rows };
      return batch(app, res, rows, 'Deleted', (row) => del(app, res, row));
    },
  },
  {
    key: 'ctrl+k',
    label: 'Kill',
    danger: true,
    requires: [{ verb: 'delete' }],
    when: (r) => is(r, 'v1/pods') && r.verbs.includes('delete'),
    run: async (app, res, rows) => {
      if (!rows.length) return;
      if (!(await app.confirm(selectionMessage('Kill', res, rows), { danger: true, title: 'Confirm Kill' })))
        return { failed: rows };
      return batch(app, res, rows, 'Killed', (row) => del(app, res, row, true));
    },
  },
  {
    key: 's',
    label: 'Scale',
    danger: true,
    requires: [{ verb: 'patch', subresource: 'scale' }],
    when: (r) => ['apps/v1/deployments', 'apps/v1/statefulsets', 'apps/v1/replicasets'].includes(r.gvr),
    run: async (app, res, rows) => {
      if (!rows.length) return;
      // k9s deliberately defaults a bulk selection to zero; one resource uses its current scale.
      let initial = '0';
      if (rows.length === 1) {
        const row = rows[0];
        initial = String(row.object?.spec?.replicas ?? 0);
        try {
          const scale = await api(k8sPath(app.ctx, res.gvr, rowNamespace(res, row), row.name, 'scale'));
          initial = String(scale.spec?.replicas ?? initial);
        } catch {
          // A user may have patch on scale without get; the table remains a useful fallback.
        }
      }
      const message = rows.length === 1 ? selectionMessage('Scale', res, rows) : `Scale [${rows.length}] ${res.name}?`;
      const n = await app.input(`${message}\nReplicas:`, initial, { title: 'Scale' });
      if (n === null) return { failed: rows };
      const count = Number(n);
      if (!/^\d+$/.test(n.trim()) || !Number.isSafeInteger(count) || count < 0) {
        app.flash('Replicas must be a non-negative integer', 'error');
        return { failed: rows };
      }
      return batch(app, res, rows, 'Scaled', (row) => mutate(app, 'scale', res, row, { replicas: count }));
    },
  },
  {
    key: 'r',
    label: 'Restart',
    danger: true,
    requires: [{ verb: 'patch' }],
    when: (r) =>
      ['apps/v1/deployments', 'apps/v1/statefulsets', 'apps/v1/daemonsets'].includes(r.gvr) &&
      r.verbs.includes('patch'),
    run: async (app, res, rows) => {
      if (!rows.length) return;
      if (!(await app.confirm(selectionMessage('Restart', res, rows), { title: 'Confirm Restart' })))
        return { failed: rows };
      return batch(app, res, rows, 'Restarted', (row) => mutate(app, 'restart', res, row));
    },
  },
  {
    key: 'x',
    label: 'Decode',
    requires: [{ verb: 'get' }],
    when: (r) => is(r, 'v1/secrets') && r.verbs.includes('get'),
    run: (app, _res, rows) => {
      const row = rows[0];
      if (!row) return;
      const decoded = Object.entries(row.object?.data ?? {})
        .map(([key, value]) => `${key}: ${decodeSecretValue(value)}`)
        .join('\n');
      app.push({ kind: 'text', title: `Secret(${fqn(row)})`, text: decoded || '(empty secret)' });
    },
  },
  ...(['cordon', 'uncordon'] as const).map((operation): RowAction => {
    const label = operation === 'cordon' ? 'Cordon' : 'Uncordon';
    return {
      key: operation === 'cordon' ? 'c' : 'u',
      label,
      danger: true,
      requires: [{ verb: 'patch' }],
      when: (r) => is(r, 'v1/nodes') && r.verbs.includes('patch'),
      run: async (app, res, rows) => {
        if (!rows.length) return;
        const message = rows.length === 1 ? `${label} ${fqn(rows[0])}?` : `${label} (${rows.length}) marked nodes?`;
        if (!(await app.confirm(message, { title: `Confirm ${label}`, danger: true }))) return { failed: rows };
        return batch(app, res, rows, operation === 'cordon' ? 'Cordoned' : 'Uncordoned', (row) =>
          mutate(app, operation, res, row),
        );
      },
    };
  }),
  {
    key: 'r',
    label: 'Drain',
    danger: true,
    requires: [
      { verb: 'patch' },
      { verb: 'list', gvr: 'v1/pods' },
      { verb: 'create', gvr: 'v1/pods', subresource: 'eviction' },
    ],
    when: (r) => is(r, 'v1/nodes') && r.verbs.includes('patch'),
    run: async (app, res, rows) => {
      if (!rows.length) return;
      if (!(await app.confirm(selectionMessage('Drain', res, rows), { danger: true, title: 'Confirm Drain' })))
        return { failed: rows };
      return batch(app, res, rows, 'Drained', async (row) => {
        const result = await mutate(app, 'drain', res, row);
        if (result.failed) {
          const failures = result.pods.filter((pod: { status: string }) => pod.status === 'failed');
          throw new Error(
            `${result.summary}; ${failures.map((pod: { namespace: string; name: string; reason?: string }) => `${pod.namespace}/${pod.name}: ${pod.reason}`).join(', ')}`,
          );
        }
      });
    },
  },
  {
    key: 't',
    label: 'Trigger',
    danger: true,
    requires: [{ verb: 'get' }, { verb: 'create', gvr: 'batch/v1/jobs' }],
    when: (r) => is(r, 'batch/v1/cronjobs') && r.verbs.includes('get'),
    run: async (app, res, rows) => {
      if (!rows.length) return;
      const message = rows.length === 1 ? `Trigger CronJob: ${fqn(rows[0])}?` : `Trigger ${rows.length} CronJobs?`;
      if (!(await app.confirm(message, { title: 'Confirm Job Trigger' }))) return { failed: rows };
      return batch(app, res, rows, 'Triggered', (row) => mutate(app, 'trigger', res, row));
    },
  },
  {
    key: 's',
    label: 'Suspend/Resume',
    danger: true,
    requires: [{ verb: 'get' }, { verb: 'patch' }],
    when: (r) => is(r, 'batch/v1/cronjobs') && r.verbs.includes('patch'),
    run: async (app, res, rows) => {
      if (!rows.length) return;
      const title = rows.length === 1 ? (rows[0].object?.spec?.suspend ? 'Resume' : 'Suspend') : 'Suspend/Resume';
      if (!(await app.confirm(rows.map(fqn).join('\n'), { title }))) return { failed: rows };
      return batch(app, res, rows, 'Toggled suspend for', (row) => mutate(app, 'suspend', res, row));
    },
  },
  {
    key: 'u',
    label: 'Use',
    requires: [{ verb: 'get' }],
    when: (r) => is(r, 'v1/namespaces'),
    run: (app, _res, rows) => {
      const row = rows[0];
      if (row) {
        app.setNs(row.name);
        app.flash(`Using namespace ${row.name}`);
      }
    },
  },
];
export default actions;
