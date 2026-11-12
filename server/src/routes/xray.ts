import type { Register } from '../app.js';
import { ctxOf, wrap } from '../app.js';
import { HttpError, kjson, resourcePath } from '../kube.js';
import { containerHealth, health, type Health } from './health.js';

const KINDS: Record<string, string> = {
  'apps/v1/deployments': 'Deployment',
  'apps/v1/statefulsets': 'StatefulSet',
  'apps/v1/daemonsets': 'DaemonSet',
  'apps/v1/replicasets': 'ReplicaSet',
  'batch/v1/jobs': 'Job',
  'batch/v1/cronjobs': 'CronJob',
  'v1/services': 'Service',
  'v1/pods': 'Pod',
  'v1/namespaces': 'Namespace',
};
const DEPENDENCIES: Record<string, string[]> = {
  Deployment: ['apps/v1/replicasets', 'v1/pods'],
  StatefulSet: ['v1/pods'],
  DaemonSet: ['v1/pods'],
  ReplicaSet: ['v1/pods'],
  Job: ['v1/pods'],
  CronJob: ['batch/v1/jobs', 'v1/pods'],
  Service: ['v1/pods'],
  Namespace: Object.keys(KINDS).filter((g) => g !== 'v1/namespaces'),
};
const REFERENCES: Record<string, string> = {
  ConfigMap: 'v1/configmaps',
  Secret: 'v1/secrets',
  ServiceAccount: 'v1/serviceaccounts',
  PersistentVolumeClaim: 'v1/persistentvolumeclaims',
};
interface TreeNode {
  id: string;
  name: string;
  kind: string;
  gvr: string;
  ns?: string;
  status: Health;
  detail: string;
  pod?: string;
  container?: string;
  children: TreeNode[];
}

/** Kubernetes LabelSelector including set-based matchExpressions. Empty selectors match nothing here. */
export function matchesSelector(selector: any, labels: Record<string, string> = {}): boolean {
  if (!selector || !Object.keys(selector).length) return false;
  const matchLabels = selector.matchLabels ?? (selector.matchExpressions ? {} : selector);
  if (!Object.entries(matchLabels).every(([key, value]) => labels[key] === value)) return false;
  return (selector.matchExpressions ?? []).every((e: any) => {
    const present = Object.hasOwn(labels, e.key);
    if (e.operator === 'In') return present && (e.values ?? []).includes(labels[e.key]);
    if (e.operator === 'NotIn') return !present || !(e.values ?? []).includes(labels[e.key]);
    if (e.operator === 'Exists') return present;
    if (e.operator === 'DoesNotExist') return !present;
    return false;
  });
}

const register: Register = (app) => {
  app.get(
    '/api/c/:ctx/xray',
    wrap(async (req, res) => {
      const ctx = ctxOf(req);
      const gvr = String(req.query.gvr ?? 'apps/v1/deployments');
      const kind = KINDS[gvr];
      if (!kind) throw new HttpError(400, 'Xray supports deploy, sts, ds, rs, job, cj, svc, po, ns');
      const ns = req.query.ns && req.query.ns !== 'all' ? String(req.query.ns) : undefined;
      const warnings: string[] = [];
      const lists = new Map<string, any[]>();
      const requested = [...new Set([gvr, ...(DEPENDENCIES[kind] ?? []), ...Object.values(REFERENCES)])];
      await Promise.all(
        requested.map(async (key) => {
          try {
            // Reference nodes need only metadata: never return secret payloads to the browser.
            const reference = ['v1/configmaps', 'v1/secrets', 'v1/serviceaccounts'].includes(key);
            const path = key === 'v1/namespaces' ? resourcePath(key, undefined, ns) : resourcePath(key, ns);
            const data = await kjson(ctx, {
              path,
              ...(reference
                ? { accept: 'application/json;as=PartialObjectMetadataList;g=meta.k8s.io;v=v1,application/json' }
                : {}),
            });
            lists.set(key, data.items ?? [data]);
          } catch (e: any) {
            if (key === gvr) throw e;
            warnings.push(`${key}: ${e.message}`);
          }
        }),
      );
      const objects = [...lists.entries()]
        .filter(([key]) => KINDS[key])
        .flatMap(([key, items]) => items.map((o) => ({ key, o })));
      const owned = new Map<string, typeof objects>();
      for (const item of objects)
        for (const owner of item.o.metadata?.ownerReferences ?? []) {
          const children = owned.get(owner.uid) ?? [];
          children.push(item);
          owned.set(owner.uid, children);
        }
      const byName = new Map(
        [...lists.entries()].flatMap(([key, items]) =>
          items.map((o) => [`${key}/${o.metadata?.namespace ?? ''}/${o.metadata?.name}`, o] as const),
        ),
      );
      function build(key: string, o: any, parent = '', ancestors = new Set<string>()): TreeNode {
        const md = o.metadata ?? {};
        const kind = KINDS[key];
        const id = `${parent}/${md.uid ?? `${key}/${md.namespace ?? ''}/${md.name}`}`;
        const node: TreeNode = {
          id,
          name: md.name,
          ns: md.namespace,
          kind,
          gvr: key,
          ...health(kind, o),
          children: [],
        };
        if (ancestors.has(md.uid)) {
          node.status = 'warn';
          node.detail = 'Cyclic owner reference';
          return node;
        }
        const lineage = new Set(ancestors).add(md.uid);
        if (kind === 'Pod') {
          node.pod = md.name;
          const statuses = [
            ...(o.status?.initContainerStatuses ?? []),
            ...(o.status?.containerStatuses ?? []),
            ...(o.status?.ephemeralContainerStatuses ?? []),
          ];
          for (const c of [
            ...(o.spec?.initContainers ?? []),
            ...(o.spec?.containers ?? []),
            ...(o.spec?.ephemeralContainers ?? []),
          ]) {
            const state = statuses.find((s) => s.name === c.name);
            node.children.push({
              id: `${id}/container/${c.name}`,
              name: c.name,
              kind: 'Container',
              gvr: 'v1/pods',
              ns: md.namespace,
              pod: md.name,
              container: c.name,
              ...containerHealth(state),
              children: [],
            });
          }
          const refs = new Map<string, { kind: string; name: string; optional: boolean }>();
          const add = (kind: string, name?: string, optional = false) => {
            if (!name) return;
            const previous = refs.get(`${kind}/${name}`);
            refs.set(`${kind}/${name}`, { kind, name, optional: previous ? previous.optional && optional : optional });
          };
          add('ServiceAccount', o.spec?.serviceAccountName || 'default');
          for (const secret of o.spec?.imagePullSecrets ?? []) add('Secret', secret.name);
          for (const volume of o.spec?.volumes ?? []) {
            add('ConfigMap', volume.configMap?.name, volume.configMap?.optional);
            add('Secret', volume.secret?.secretName, volume.secret?.optional);
            add('PersistentVolumeClaim', volume.persistentVolumeClaim?.claimName);
            if (volume.ephemeral) add('PersistentVolumeClaim', `${md.name}-${volume.name}`);
            for (const source of volume.projected?.sources ?? []) {
              add('ConfigMap', source.configMap?.name, source.configMap?.optional);
              add('Secret', source.secret?.name, source.secret?.optional);
            }
            add('Secret', volume.csi?.nodePublishSecretRef?.name);
          }
          for (const c of [
            ...(o.spec?.containers ?? []),
            ...(o.spec?.initContainers ?? []),
            ...(o.spec?.ephemeralContainers ?? []),
          ]) {
            for (const env of c.env ?? []) {
              add('ConfigMap', env.valueFrom?.configMapKeyRef?.name, env.valueFrom?.configMapKeyRef?.optional);
              add('Secret', env.valueFrom?.secretKeyRef?.name, env.valueFrom?.secretKeyRef?.optional);
            }
            for (const env of c.envFrom ?? []) {
              add('ConfigMap', env.configMapRef?.name, env.configMapRef?.optional);
              add('Secret', env.secretRef?.name, env.secretRef?.optional);
            }
          }
          for (const ref of refs.values()) {
            const refGvr = REFERENCES[ref.kind];
            const object = byName.get(`${refGvr}/${md.namespace}/${ref.name}`);
            const summary = object
              ? health(ref.kind, object)
              : {
                  status: ref.optional && lists.has(refGvr) ? ('done' as const) : ('warn' as const),
                  detail: lists.has(refGvr) ? (ref.optional ? 'Optional · absent' : 'Missing') : 'Unavailable',
                };
            node.children.push({
              id: `${id}/${ref.kind}/${ref.name}`,
              name: ref.name,
              ns: md.namespace,
              kind: ref.kind,
              gvr: refGvr,
              ...summary,
              children: [],
            });
          }
        } else {
          let children = owned.get(md.uid) ?? [];
          if (kind === 'Service')
            children = objects.filter(
              (x) =>
                x.key === 'v1/pods' &&
                x.o.metadata?.namespace === md.namespace &&
                matchesSelector(o.spec?.selector, x.o.metadata?.labels),
            );
          if (kind === 'Namespace')
            children = objects.filter(
              (x) =>
                x.o.metadata?.namespace === md.name &&
                (x.key === 'v1/services' ||
                  !(x.o.metadata?.ownerReferences ?? []).some((owner: any) =>
                    objects.some((p) => p.o.metadata?.uid === owner.uid),
                  )),
            );
          node.children = children
            .sort((a, b) => a.o.metadata.name.localeCompare(b.o.metadata.name))
            .map((child) => build(child.key, child.o, id, lineage));
        }
        return node;
      }
      const roots = (lists.get(gvr) ?? [])
        .sort((a, b) =>
          `${a.metadata.namespace}/${a.metadata.name}`.localeCompare(`${b.metadata.namespace}/${b.metadata.name}`),
        )
        .map((o) => build(gvr, o));
      res.json({ roots, warnings });
    }),
  );
};
export default register;
