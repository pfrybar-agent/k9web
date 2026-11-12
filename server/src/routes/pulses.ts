import type { Register } from '../app.js';
import { ctxOf, wrap } from '../app.js';
import { kjson, resourcePath } from '../kube.js';
import { completeNodeUtilization } from './core.js';
import { health } from './health.js';

// Same corpus and ordering as k9s internal/model/pulse_health.go.
const RESOURCES = [
  ['Nodes', 'Node', 'v1/nodes', false],
  ['Namespaces', 'Namespace', 'v1/namespaces', false],
  ['Services', 'Service', 'v1/services', true],
  ['Events', 'Event', 'v1/events', true],
  ['Pods', 'Pod', 'v1/pods', true],
  ['Deployments', 'Deployment', 'apps/v1/deployments', true],
  ['StatefulSets', 'StatefulSet', 'apps/v1/statefulsets', true],
  ['DaemonSets', 'DaemonSet', 'apps/v1/daemonsets', true],
  ['Jobs', 'Job', 'batch/v1/jobs', true],
  ['CronJobs', 'CronJob', 'batch/v1/cronjobs', true],
  ['PVs', 'PersistentVolume', 'v1/persistentvolumes', false],
  ['PVCs', 'PersistentVolumeClaim', 'v1/persistentvolumeclaims', true],
  ['HPAs', 'HorizontalPodAutoscaler', 'autoscaling/v2/horizontalpodautoscalers', true],
  ['Ingresses', 'Ingress', 'networking.k8s.io/v1/ingresses', true],
  ['NetworkPolicies', 'NetworkPolicy', 'networking.k8s.io/v1/networkpolicies', true],
  ['ServiceAccounts', 'ServiceAccount', 'v1/serviceaccounts', true],
] as const;
const register: Register = (app) => {
  app.get(
    '/api/c/:ctx/pulses',
    wrap(async (req, res) => {
      const ctx = ctxOf(req);
      const namespace = req.query.ns && req.query.ns !== 'all' ? String(req.query.ns) : undefined;
      let nodes: any[] = [];
      const tiles = await Promise.all(
        RESOURCES.map(async ([title, kind, gvr, namespaced]) => {
          try {
            const items: any[] =
              (await kjson(ctx, { path: resourcePath(gvr, namespaced ? namespace : undefined) })).items ?? [];
            if (kind === 'Node') nodes = items;
            const ok = items.filter((o) => ['ok', 'done'].includes(health(kind, o).status)).length;
            return { title, gvr, ok, failing: items.length - ok, total: items.length };
          } catch (e: any) {
            return { title, gvr, ok: null, failing: null, total: null, error: e.message };
          }
        }),
      );
      let cpu: number | null = null;
      let mem: number | null = null;
      let metricsError: string | undefined;
      try {
        const metrics: any[] = (await kjson(ctx, { path: '/apis/metrics.k8s.io/v1beta1/nodes' })).items ?? [];
        ({ cpu, mem } = completeNodeUtilization(nodes, metrics));
        if (cpu === null || mem === null) metricsError = 'Node metrics incomplete';
      } catch (e: any) {
        metricsError = e.message;
      }
      res.json({ namespace: namespace ?? 'all', tiles, cpu, mem, metricsError, sampledAt: new Date().toISOString() });
    }),
  );
};
export default register;
