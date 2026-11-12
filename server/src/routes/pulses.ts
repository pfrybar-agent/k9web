import type { Register } from '../app.js';
import { ctxOf, wrap } from '../app.js';
import { kjson, resourcePath } from '../kube.js';
import { parseCpu, parseMem } from './core.js';
import { health } from './health.js';

const RESOURCES = [
  ['Deployments', 'Deployment', 'apps/v1/deployments'],
  ['ReplicaSets', 'ReplicaSet', 'apps/v1/replicasets'],
  ['StatefulSets', 'StatefulSet', 'apps/v1/statefulsets'],
  ['DaemonSets', 'DaemonSet', 'apps/v1/daemonsets'],
  ['Pods', 'Pod', 'v1/pods'],
  ['Jobs', 'Job', 'batch/v1/jobs'],
  ['Events', 'Event', 'v1/events'],
  ['PVs', 'PersistentVolume', 'v1/persistentvolumes'],
  ['Nodes', 'Node', 'v1/nodes'],
];
const register: Register = (app) => {
  app.get(
    '/api/c/:ctx/pulses',
    wrap(async (req, res) => {
      const ctx = ctxOf(req);
      let nodes: any[] = [];
      const tiles = await Promise.all(
        RESOURCES.map(async ([title, kind, gvr]) => {
          try {
            const items: any[] = (await kjson(ctx, { path: resourcePath(gvr) })).items ?? [];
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
        const byName = new Map(metrics.map((m) => [m.metadata.name, m]));
        // A partial sample would understate utilization: report unavailable instead.
        if (!nodes.length || nodes.some((n) => !byName.has(n.metadata.name)))
          throw new Error('Node metrics incomplete');
        const capacityCpu = nodes.reduce((sum, n) => sum + parseCpu(n.status?.allocatable?.cpu), 0);
        const capacityMem = nodes.reduce((sum, n) => sum + parseMem(n.status?.allocatable?.memory), 0);
        const usedCpu = nodes.reduce((sum, n) => sum + parseCpu(byName.get(n.metadata.name)?.usage?.cpu), 0);
        const usedMem = nodes.reduce((sum, n) => sum + parseMem(byName.get(n.metadata.name)?.usage?.memory), 0);
        cpu = capacityCpu ? Math.round((usedCpu / capacityCpu) * 100) : null;
        mem = capacityMem ? Math.round((usedMem / capacityMem) * 100) : null;
      } catch (e: any) {
        metricsError = e.message;
      }
      res.json({ tiles, cpu, mem, metricsError, sampledAt: new Date().toISOString() });
    }),
  );
};
export default register;
