// Row health classification used for k9s-like row colors.
import type { ApiResource, Column, Row } from '../types';

export type RowStatus = 'ok' | 'warn' | 'err' | 'done' | 'kill';

const BAD =
  /(Error|Failed|CrashLoopBackOff|BackOff|ImagePull|ErrImage|Evicted|OOMKilled|NotReady|Lost|Unknown|Invalid|CreateContainerConfigError)/;

function ratio(v: any): [number, number] | null {
  const m = /^(\d+)\/(\d+)$/.exec(String(v ?? ''));
  return m ? [+m[1], +m[2]] : null;
}

export function rowStatus(res: ApiResource, cols: Column[], row: Row): RowStatus {
  const o = row.object;
  if (o?.metadata?.deletionTimestamp) return 'kill';
  const cell = (name: string) => {
    const i = cols.findIndex((c) => c.name.toLowerCase() === name.toLowerCase());
    return i >= 0 ? row.cells[i] : undefined;
  };
  switch (res.kind) {
    case 'Pod': {
      const s = String(cell('Status') ?? o?.status?.phase ?? '');
      if (s === 'Completed' || s === 'Succeeded') return 'done';
      if (s === 'Terminating') return 'kill';
      if (BAD.test(s) || s.startsWith('Init:Error') || s.startsWith('Init:Crash')) return 'err';
      if (s !== 'Running') return 'warn';
      const r = ratio(cell('Ready'));
      if (r && r[0] !== r[1]) return 'warn';
      return 'ok';
    }
    case 'Deployment':
    case 'StatefulSet':
    case 'ReplicaSet': {
      const r = ratio(cell('Ready'));
      const desired = o?.spec?.replicas ?? 0;
      const ready = o?.status?.readyReplicas ?? 0;
      if (r ? r[0] !== r[1] : ready !== desired) return ready === 0 && desired > 0 ? 'err' : 'warn';
      return 'ok';
    }
    case 'DaemonSet': {
      const st = o?.status ?? {};
      if ((st.numberReady ?? 0) !== (st.desiredNumberScheduled ?? 0)) return 'warn';
      return 'ok';
    }
    case 'Job': {
      const conds: any[] = o?.status?.conditions ?? [];
      if (conds.some((c) => c.type === 'Failed' && c.status === 'True')) return 'err';
      if (conds.some((c) => c.type === 'Complete' && c.status === 'True')) return 'done';
      return 'ok';
    }
    case 'Node': {
      const s = String(cell('Status') ?? '');
      if (s.includes('NotReady') || s.includes('Unknown')) return 'err';
      if (s.includes('SchedulingDisabled')) return 'warn';
      return 'ok';
    }
    case 'Event':
      return (o?.type ?? cell('Type')) === 'Warning' ? 'warn' : 'ok';
    case 'PersistentVolumeClaim':
    case 'PersistentVolume': {
      const s = String(cell('Status') ?? o?.status?.phase ?? '');
      if (s === 'Pending' || s === 'Released') return 'warn';
      if (s === 'Failed' || s === 'Lost') return 'err';
      return 'ok';
    }
    case 'Namespace':
      return o?.status?.phase === 'Terminating' ? 'kill' : 'ok';
  }
  if (row.cells.some((c) => typeof c === 'string' && BAD.test(c))) return 'err';
  return 'ok';
}
