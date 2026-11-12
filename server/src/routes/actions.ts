import express, { type Request } from 'express';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import YAML from 'yaml';
import { wrap, ctxOf, type Register } from '../app.js';
import { discover, kjson, resourcePath, HttpError, type ApiResource } from '../kube.js';

const execFileAsync = promisify(execFile);
let kubectlUnavailable = false;

interface Target {
  ctx: string | undefined;
  resource: ApiResource;
  ns: string | undefined;
  name: string;
  path: string;
}

type ActionBody = Record<string, unknown>;
type ActionHandler = (target: Target, body: ActionBody) => Promise<unknown>;

/** Discovery is authoritative about scope, even if a client supplies a namespace. */
async function resolveTarget(req: Request, values: Record<string, unknown>): Promise<Target> {
  const ctx = ctxOf(req);
  const gvr = String(values.gvr ?? '');
  const name = String(values.name ?? '');
  if (!gvr || !name) throw new HttpError(400, 'gvr and name are required');
  const resource = (await discover(ctx)).find((r) => r.gvr === gvr);
  if (!resource) throw new HttpError(404, `unknown resource ${gvr}`);
  const ns = resource.namespaced ? String(values.ns ?? '') : undefined;
  if (resource.namespaced && (!ns || ns === 'all')) {
    throw new HttpError(400, 'A concrete namespace is required for this resource');
  }
  return { ctx, resource, ns, name, path: resourcePath(gvr, ns, name) };
}

function getObject(target: Target) {
  return kjson<any>(target.ctx, { path: target.path });
}

function patchObject(target: Target, patch: unknown, subresource?: string) {
  return kjson(target.ctx, {
    method: 'PATCH',
    path: target.path + (subresource ? `/${subresource}` : ''),
    contentType: 'application/merge-patch+json',
    body: JSON.stringify(patch),
  });
}

function requireResource(target: Target, ...gvrs: string[]) {
  if (!gvrs.includes(target.resource.gvr)) {
    throw new HttpError(400, `Action is not supported for ${target.resource.gvr}`);
  }
}

function yamlObject(object: any): string {
  const copy = structuredClone(object);
  if (copy.metadata) delete copy.metadata.managedFields;
  const ordered: Record<string, unknown> = {};
  for (const key of ['apiVersion', 'kind']) if (key in copy) ordered[key] = copy[key];
  for (const [key, value] of Object.entries(copy)) if (!(key in ordered)) ordered[key] = value;
  return YAML.stringify(ordered, { lineWidth: 0 });
}

function renderTree(value: any, indent = 0): string[] {
  const pad = ' '.repeat(indent);
  if (value == null) return [`${pad}<none>`];
  if (typeof value !== 'object') return [`${pad}${String(value)}`];
  const entries = Array.isArray(value) ? value.map((item, i) => [String(i), item]) : Object.entries(value);
  return entries.flatMap(([key, item]) => {
    const scalar = item === null || typeof item !== 'object';
    return [
      `${pad}${key}:  ${scalar ? (item ?? '<none>') : ''}`.trimEnd(),
      ...(scalar ? [] : renderTree(item, indent + 2)),
    ];
  });
}

function renderMap(label: string, values: Record<string, unknown> = {}): string[] {
  const prefix = `${label}:`.padEnd(14);
  const entries = Object.entries(values).sort(([a], [b]) => a.localeCompare(b));
  if (!entries.length) return [`${prefix}<none>`];
  return entries.flatMap(([key, value], index) => {
    const lines = `${key}=${String(value)}`.split('\n');
    return lines.map((line, lineIndex) => `${index === 0 && lineIndex === 0 ? prefix : ' '.repeat(14)}${line}`);
  });
}

function relativeAge(timestamp?: string): string {
  if (!timestamp) return '<unknown>';
  const seconds = Math.max(0, Math.floor((Date.now() - Date.parse(timestamp)) / 1000));
  if (!Number.isFinite(seconds)) return '<unknown>';
  if (seconds < 120) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 120) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

function eventTimestamp(event: any): string | undefined {
  return event.series?.lastObservedTime ?? event.lastTimestamp ?? event.eventTime ?? event.metadata?.creationTimestamp;
}

function renderEvents(events: any[]): string[] {
  if (!events.length) return ['Events:       <none>'];
  const rows = events
    .sort((a, b) => String(eventTimestamp(a) ?? '').localeCompare(String(eventTimestamp(b) ?? '')))
    .map((event) => [
      event.type ?? '',
      event.reason ?? '',
      relativeAge(eventTimestamp(event)),
      event.reportingController || event.source?.component || '',
      String(event.message ?? event.note ?? '').replace(/\s+/g, ' '),
    ]);
  const headers = ['Type', 'Reason', 'Age', 'From', 'Message'];
  const widths = headers.map((header, i) => Math.max(header.length, ...rows.map((row) => row[i].length)));
  const format = (row: string[]) =>
    `  ${row.map((cell, i) => (i === row.length - 1 ? cell : cell.padEnd(widths[i]))).join('  ')}`;
  return ['Events:', format(headers), format(headers.map((header) => '-'.repeat(header.length))), ...rows.map(format)];
}

function fallbackDescribe(object: any, events: any[]): string {
  const metadata = object.metadata ?? {};
  return [
    `Name:         ${metadata.name ?? ''}`,
    ...(metadata.namespace ? [`Namespace:    ${metadata.namespace}`] : []),
    ...renderMap('Labels', metadata.labels),
    ...renderMap('Annotations', metadata.annotations),
    `Created:      ${metadata.creationTimestamp ?? '<unknown>'}`,
    '',
    'Spec:',
    ...renderTree(object.spec ?? {}, 2),
    '',
    'Status:',
    ...renderTree(object.status ?? {}, 2),
    '',
    ...renderEvents(events),
    '',
  ].join('\n');
}

async function describe(target: Target): Promise<string> {
  // Fetch first so API errors retain their actual HTTP status (including NotFound).
  const object = await getObject(target);
  let warning = '';
  if (!kubectlUnavailable) {
    const { resource, name, ns, ctx } = target;
    const args = [
      'describe',
      `${resource.name}${resource.group ? `.${resource.group}` : ''}`,
      name,
      '--cache-dir=/tmp/k9web-kubectl-cache',
    ];
    if (ns) args.push('-n', ns);
    if (ctx) args.push('--context', ctx);
    try {
      const output = await execFileAsync('kubectl', args, { timeout: 15000, maxBuffer: 4 * 1024 * 1024 });
      return output.stdout;
    } catch (error: any) {
      if (error.code === 'ENOENT') kubectlUnavailable = true;
      else {
        // A deletion or permission change may have raced the first GET.
        await getObject(target);
        warning = `Warning: kubectl describe failed; using API details.\n${String(error.stderr || error.message).trim()}\n\n`;
      }
    }
  }
  const eventQuery = new URLSearchParams({ fieldSelector: `involvedObject.uid=${object.metadata?.uid}` });
  let events: any[] = [];
  if (object.metadata?.uid) {
    try {
      const result = await kjson<any>(target.ctx, { path: `${resourcePath('v1/events', target.ns)}?${eventQuery}` });
      events = result.items ?? [];
    } catch (error: any) {
      warning += `Warning: unable to read events: ${error.message}\n\n`;
    }
  }
  return warning + fallbackDescribe(object, events);
}

async function scale(target: Target, body: ActionBody) {
  requireResource(target, 'apps/v1/deployments', 'apps/v1/statefulsets', 'apps/v1/replicasets');
  const replicas = body.replicas;
  if (typeof replicas !== 'number' || !Number.isSafeInteger(replicas) || replicas < 0) {
    throw new HttpError(400, 'replicas must be a non-negative integer');
  }
  return patchObject(target, { spec: { replicas } }, 'scale');
}

async function restart(target: Target) {
  requireResource(target, 'apps/v1/deployments', 'apps/v1/statefulsets', 'apps/v1/daemonsets');
  return patchObject(target, {
    spec: {
      template: { metadata: { annotations: { 'kubectl.kubernetes.io/restartedAt': new Date().toISOString() } } },
    },
  });
}

async function cordon(target: Target) {
  requireResource(target, 'v1/nodes');
  return patchObject(target, { spec: { unschedulable: true } });
}

async function uncordon(target: Target) {
  requireResource(target, 'v1/nodes');
  return patchObject(target, { spec: { unschedulable: false } });
}

async function suspend(target: Target) {
  requireResource(target, 'batch/v1/cronjobs');
  const object = await getObject(target);
  return patchObject(target, { spec: { suspend: !object.spec?.suspend } });
}

async function trigger(target: Target) {
  requireResource(target, 'batch/v1/cronjobs');
  const cronjob = await getObject(target);
  const template = cronjob.spec?.jobTemplate;
  if (!template?.spec) throw new HttpError(400, 'CronJob has no jobTemplate.spec');
  const job = {
    apiVersion: 'batch/v1',
    kind: 'Job',
    metadata: {
      generateName: `${target.name.slice(0, 50)}-manual-`,
      namespace: target.ns,
      labels: template.metadata?.labels,
      annotations: { ...template.metadata?.annotations, 'cronjob.kubernetes.io/instantiate': 'manual' },
      ownerReferences: [
        {
          apiVersion: cronjob.apiVersion,
          kind: cronjob.kind,
          name: target.name,
          uid: cronjob.metadata.uid,
          controller: true,
          blockOwnerDeletion: true,
        },
      ],
    },
    spec: structuredClone(template.spec),
  };
  return kjson(target.ctx, {
    method: 'POST',
    path: resourcePath('batch/v1/jobs', target.ns),
    contentType: 'application/json',
    body: JSON.stringify(job),
  });
}

interface PodDrainResult {
  namespace: string;
  name: string;
  status: 'evicted' | 'skipped' | 'failed';
  reason?: string;
  code?: number;
}

async function evictPod(target: Target, pod: any): Promise<PodDrainResult> {
  const { name, namespace, annotations, ownerReferences, deletionTimestamp } = pod.metadata;
  const result = { namespace, name };
  if (annotations?.['kubernetes.io/config.mirror']) return { ...result, status: 'skipped', reason: 'Mirror pod' };
  if (ownerReferences?.some((owner: any) => owner.kind === 'DaemonSet')) {
    return { ...result, status: 'skipped', reason: 'DaemonSet pod' };
  }
  if (deletionTimestamp) return { ...result, status: 'skipped', reason: 'Already terminating' };
  try {
    await kjson(target.ctx, {
      method: 'POST',
      path: resourcePath('v1/pods', namespace, name, 'eviction'),
      contentType: 'application/json',
      body: JSON.stringify({
        apiVersion: 'policy/v1',
        kind: 'Eviction',
        metadata: { name, namespace },
        deleteOptions: { gracePeriodSeconds: 30 },
      }),
    });
    return { ...result, status: 'evicted' };
  } catch (error: any) {
    return {
      ...result,
      status: 'failed',
      reason: error.message,
      code: error instanceof HttpError ? error.status : undefined,
    };
  }
}

async function drain(target: Target) {
  await cordon(target);
  const query = new URLSearchParams({ fieldSelector: `spec.nodeName=${target.name}` });
  const list = await kjson<any>(target.ctx, { path: `${resourcePath('v1/pods')}?${query}` });
  const pods: PodDrainResult[] = [];
  for (const pod of list.items ?? []) pods.push(await evictPod(target, pod));
  const count = (status: PodDrainResult['status']) => pods.filter((pod) => pod.status === status).length;
  const evicted = count('evicted');
  const skipped = count('skipped');
  const failed = count('failed');
  return {
    evicted,
    skipped,
    failed,
    pods,
    summary: `${target.name}: ${evicted} eviction(s) accepted, ${skipped} skipped, ${failed} failed; node cordoned`,
  };
}

const handlers: Record<string, ActionHandler> = { scale, restart, cordon, uncordon, suspend, trigger, drain };

const register: Register = (app) => {
  app.use('/api/c/:ctx/action', express.json({ limit: '20mb' }));
  app.use('/api/c/:ctx/yaml', express.text({ type: '*/*', limit: '20mb' }));
  app.get(
    '/api/c/:ctx/describe',
    wrap(async (req, res) => {
      res.type('text/plain').send(await describe(await resolveTarget(req, req.query)));
    }),
  );
  app.get(
    '/api/c/:ctx/yaml',
    wrap(async (req, res) => {
      res.type('text/yaml').send(yamlObject(await getObject(await resolveTarget(req, req.query))));
    }),
  );
  app.route('/api/c/:ctx/yaml').put(saveYaml).patch(saveYaml);

  function saveYaml(req: Request, res: import('express').Response, next: import('express').NextFunction) {
    return wrap(async (req, res) => {
      const target = await resolveTarget(req, req.query);
      let object: any;
      try {
        object = YAML.parse(String(req.body ?? ''));
      } catch (error: any) {
        throw new HttpError(400, error.message);
      }
      if (!object || typeof object !== 'object' || Array.isArray(object)) {
        throw new HttpError(400, 'YAML must contain an object');
      }
      const patch = req.method === 'PATCH';
      // JSON Patch replaces the whole edited document while requiring only patch permission.
      // The edited resourceVersion lets Kubernetes reject concurrent changes with a conflict.
      if (patch && !object.metadata?.resourceVersion) throw new HttpError(400, 'metadata.resourceVersion is required');
      const result = await kjson(target.ctx, {
        method: patch ? 'PATCH' : 'PUT',
        path: target.path,
        contentType: patch ? 'application/json-patch+json' : 'application/json',
        body: JSON.stringify(patch ? [{ op: 'replace', path: '', value: object }] : object),
      });
      res.type('text/yaml').send(yamlObject(result));
    })(req, res, next);
  }
  app.post(
    '/api/c/:ctx/action/:action',
    wrap(async (req, res) => {
      const action = String(req.params.action);
      const handler = Object.hasOwn(handlers, action) ? handlers[action] : undefined;
      if (!handler) throw new HttpError(400, `unknown action ${action}`);
      const body = req.body ?? {};
      res.json(await handler(await resolveTarget(req, body), body));
    }),
  );
};

export default register;
