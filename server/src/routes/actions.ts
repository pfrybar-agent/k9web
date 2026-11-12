import type { Register } from '../app.js';
import express from 'express';
import { wrap, ctxOf } from '../app.js';
import { discover, kjson, kraw, resourcePath, HttpError } from '../kube.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import YAML from 'yaml';

const execFileAsync = promisify(execFile);
const getObject = async (ctx: string | undefined, gvr: string, ns: string, name: string) =>
  kjson<any>(ctx, { path: resourcePath(gvr, ns, name) });
function yamlObject(o: any) {
  const x = structuredClone(o);
  if (x.metadata) delete x.metadata.managedFields;
  const ordered: any = {};
  for (const k of ['apiVersion', 'kind']) if (k in x) ordered[k] = x[k];
  for (const [k, v] of Object.entries(x)) if (!(k in ordered)) ordered[k] = v;
  return YAML.stringify(ordered, { lineWidth: 0 });
}
function tree(value: any, indent = 0): string[] {
  const pad = ' '.repeat(indent);
  if (value === null || value === undefined) return [`${pad}<none>`];
  if (typeof value !== 'object') return [`${pad}${String(value)}`];
  const entries = Array.isArray(value) ? value.map((v, i) => [String(i), v]) : Object.entries(value);
  return entries.flatMap(([k, v]) => {
    const scalar = v === null || typeof v !== 'object';
    return [`${pad}${k}:  ${scalar ? (v ?? '<none>') : ''}`.trimEnd(), ...(scalar ? [] : tree(v, indent + 2))];
  });
}
function fallbackDescribe(o: any, events: any[]) {
  const m = o.metadata ?? {};
  const lines = [
    `Name:         ${m.name ?? ''}`,
    `Namespace:    ${m.namespace ?? '<none>'}`,
    `Labels:       ${
      Object.entries(m.labels ?? {})
        .map(([k, v]) => `${k}=${v}`)
        .join(', ') || '<none>'
    }`,
    `Annotations:  ${
      Object.entries(m.annotations ?? {})
        .map(([k, v]) => `${k}=${v}`)
        .join(', ') || '<none>'
    }`,
    `Created:      ${m.creationTimestamp ?? '<unknown>'}`,
    '',
    'Spec:',
  ];
  lines.push(...tree(o.spec ?? {}, 2), '', 'Status:');
  lines.push(...tree(o.status ?? {}, 2), '', 'Events:');
  lines.push('Type     Reason                 Age   From               Message');
  for (const e of events)
    lines.push(
      `${e.type ?? ''}      ${e.reason ?? ''}  ${e.lastTimestamp ?? e.eventTime ?? ''}  ${e.source?.component ?? ''}  ${e.message ?? ''}`,
    );
  return lines.join('\n') + '\n';
}
const register: Register = (app) => {
  app.use('/api/c/:ctx/action', express.json({ limit: '20mb' }));
  app.use('/api/c/:ctx/yaml', express.text({ type: '*/*', limit: '20mb' }));
  app.get(
    '/api/c/:ctx/describe',
    wrap(async (req, res) => {
      const ctx = ctxOf(req),
        gvr = String(req.query.gvr ?? ''),
        ns = String(req.query.ns ?? ''),
        name = String(req.query.name ?? '');
      if (!gvr || !name) throw new HttpError(400, 'gvr and name are required');
      const r = (await discover(ctx)).find((x) => x.gvr === gvr);
      if (!r) throw new HttpError(404, `unknown resource ${gvr}`);
      if (process.env.PATH) {
        try {
          const args = ['describe', `${r.name}${r.group ? `.${r.group}` : ''}`, name];
          if (ns) args.push('-n', ns);
          if (ctx) args.push('--context', ctx);
          const out = await execFileAsync('kubectl', args, {
            timeout: 15000,
            env: process.env,
            maxBuffer: 4 * 1024 * 1024,
          });
          return res.type('text/plain').send(out.stdout);
        } catch {}
      }
      const o = await getObject(ctx, gvr, ns, name);
      const ev =
        ns && o.metadata?.uid
          ? await kjson<any>(ctx, {
              path: `/api/v1/namespaces/${encodeURIComponent(ns)}/events?fieldSelector=${encodeURIComponent(`involvedObject.uid=${o.metadata.uid}`)}`,
            }).catch(() => ({ items: [] }))
          : { items: [] };
      res.type('text/plain').send(fallbackDescribe(o, ev.items ?? []));
    }),
  );
  app.get(
    '/api/c/:ctx/yaml',
    wrap(async (req, res) => {
      const o = await getObject(
        ctxOf(req),
        String(req.query.gvr ?? ''),
        String(req.query.ns ?? ''),
        String(req.query.name ?? ''),
      );
      res.type('text/yaml').send(yamlObject(o));
    }),
  );
  app.put(
    '/api/c/:ctx/yaml',
    wrap(async (req, res) => {
      const ctx = ctxOf(req),
        gvr = String(req.query.gvr ?? ''),
        ns = String(req.query.ns ?? ''),
        name = String(req.query.name ?? '');
      let o: any;
      try {
        o = YAML.parse(String(req.body ?? ''));
      } catch (e: any) {
        throw new HttpError(400, e.message);
      }
      if (!o || typeof o !== 'object') throw new HttpError(400, 'YAML must contain an object');
      const result = await kjson<any>(ctx, {
        method: 'PUT',
        path: resourcePath(gvr, ns, name),
        contentType: 'application/json',
        body: JSON.stringify(o),
      });
      res.type('text/yaml').send(yamlObject(result));
    }),
  );
  app.post(
    '/api/c/:ctx/action/:action',
    wrap(async (req, res) => {
      const ctx = ctxOf(req),
        action = String(req.params.action),
        body = req.body ?? {},
        gvr = String(body.gvr ?? ''),
        ns = String(body.ns ?? ''),
        name = String(body.name ?? '');
      if (!gvr || !name) throw new HttpError(400, 'gvr and name are required');
      const path = resourcePath(gvr, ns, name);
      let result: any;
      const patch = async (p: any, type = 'application/merge-patch+json') =>
        kjson<any>(ctx, { method: 'PATCH', path, contentType: type, body: JSON.stringify(p) });
      if (action === 'scale')
        result = await kjson(ctx, {
          method: 'PATCH',
          path: `${path}/scale`,
          contentType: 'application/merge-patch+json',
          body: JSON.stringify({ spec: { replicas: Number(body.replicas) } }),
        });
      else if (action === 'restart')
        result = await patch({
          spec: {
            template: { metadata: { annotations: { 'kubectl.kubernetes.io/restartedAt': new Date().toISOString() } } },
          },
        });
      else if (action === 'cordon' || action === 'uncordon')
        result = await patch({ spec: { unschedulable: action === 'cordon' } });
      else if (action === 'suspend') {
        const o = await getObject(ctx, gvr, ns, name);
        result = await patch({ spec: { suspend: !o.spec?.suspend } });
      } else if (action === 'trigger') {
        const cj = await getObject(ctx, gvr, ns, name);
        const suffix = Math.random().toString(36).slice(2, 8);
        const job = {
          apiVersion: 'batch/v1',
          kind: 'Job',
          metadata: {
            name: `${name}-manual-${suffix}`,
            namespace: ns,
            ownerReferences: [
              {
                apiVersion: cj.apiVersion,
                kind: cj.kind,
                name,
                uid: cj.metadata.uid,
                controller: true,
                blockOwnerDeletion: true,
              },
            ],
          },
          spec: structuredClone(cj.spec.jobTemplate.spec),
        };
        result = await kjson(ctx, {
          method: 'POST',
          path: resourcePath('batch/v1/jobs', ns),
          contentType: 'application/json',
          body: JSON.stringify(job),
        });
      } else if (action === 'drain') {
        await patch({ spec: { unschedulable: true } });
        const pods = await kjson<any>(ctx, {
          path: `/api/v1/pods?fieldSelector=${encodeURIComponent(`spec.nodeName=${name}`)}`,
        });
        const skipped = (pods.items ?? []).filter(
          (p: any) =>
            p.metadata?.ownerReferences?.some((o: any) => o.kind === 'DaemonSet') ||
            p.metadata?.annotations?.['kubernetes.io/config.mirror'],
        );
        for (const p of (pods.items ?? []).filter((x: any) => !skipped.includes(x))) {
          if (p.metadata?.deletionTimestamp) continue;
          await kjson(ctx, {
            method: 'POST',
            path: `/api/v1/namespaces/${encodeURIComponent(p.metadata.namespace)}/pods/${encodeURIComponent(p.metadata.name)}/eviction`,
            contentType: 'application/json',
            body: JSON.stringify({
              apiVersion: 'policy/v1',
              kind: 'Eviction',
              metadata: { name: p.metadata.name, namespace: p.metadata.namespace },
              deleteOptions: { gracePeriodSeconds: 30 },
            }),
          });
        }
        result = { drained: (pods.items ?? []).length - skipped.length, skipped: skipped.length };
      } else throw new HttpError(400, `unknown action ${action}`);
      res.json(result);
    }),
  );
};
export default register;
