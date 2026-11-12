/** Health summaries shared by the Xray tree and Pulses dashboard. */
export type Health = 'ok' | 'warn' | 'err' | 'done' | 'kill';
export interface HealthSummary {
  status: Health;
  detail: string;
}

const BAD_WAIT = /Error|ErrImage|ImagePullBackOff|CrashLoopBackOff|Invalid|CreateContainerConfigError/;

export function containerHealth(container: any): HealthSummary {
  const state = container?.state ?? {};
  if (state.terminated)
    return {
      status: state.terminated.exitCode === 0 ? 'done' : 'err',
      detail: state.terminated.reason ?? `Exit ${state.terminated.exitCode}`,
    };
  if (state.waiting)
    return {
      status: BAD_WAIT.test(state.waiting.reason ?? '') ? 'err' : 'warn',
      detail: state.waiting.reason ?? 'Waiting',
    };
  return { status: container?.ready ? 'ok' : 'warn', detail: state.running ? 'Running' : 'Pending' };
}

export function health(kind: string, o: any): HealthSummary {
  const s = o.status ?? {};
  const conditions: any[] = s.conditions ?? [];
  const has = (type: string) => conditions.some((c) => c.type === type && c.status === 'True');
  if (o.metadata?.deletionTimestamp) return { status: 'kill', detail: 'Terminating' };
  if (kind === 'Pod') {
    if (s.phase === 'Succeeded') return { status: 'done', detail: 'Completed' };
    const statuses = [...(s.initContainerStatuses ?? []), ...(s.containerStatuses ?? [])];
    const bad = statuses.find((c) => containerHealth(c).status === 'err');
    if (s.phase === 'Failed' || bad)
      return {
        status: 'err',
        detail: bad?.state?.waiting?.reason ?? bad?.state?.terminated?.reason ?? s.reason ?? 'Failed',
      };
    const ready = (s.containerStatuses ?? []).filter((c: any) => c.ready).length;
    const total = o.spec?.containers?.length ?? 0;
    return {
      status: s.phase === 'Running' && has('Ready') ? 'ok' : 'warn',
      detail: `${ready}/${total} ${s.phase ?? 'Pending'}`,
    };
  }
  if (['Deployment', 'StatefulSet', 'ReplicaSet', 'DaemonSet'].includes(kind)) {
    const desired = kind === 'DaemonSet' ? (s.desiredNumberScheduled ?? 0) : (o.spec?.replicas ?? 1);
    const ready = kind === 'DaemonSet' ? (s.numberReady ?? 0) : (s.readyReplicas ?? 0);
    return { status: ready >= desired ? 'ok' : ready ? 'warn' : 'err', detail: `${ready}/${desired} ready` };
  }
  if (kind === 'Job') {
    if (has('Complete')) return { status: 'done', detail: 'Complete' };
    if (has('Failed') || has('FailureTarget')) return { status: 'err', detail: 'Failed' };
    return { status: 'ok', detail: `${s.active ?? 0} active, ${s.succeeded ?? 0} succeeded` };
  }
  if (kind === 'CronJob')
    return {
      status: o.spec?.suspend ? 'warn' : 'ok',
      detail: o.spec?.suspend ? 'Suspended' : (o.spec?.schedule ?? ''),
    };
  if (kind === 'Node') {
    const pressure = conditions.some((c) => c.type.endsWith('Pressure') && c.status === 'True');
    return {
      status: !has('Ready') ? 'err' : pressure || o.spec?.unschedulable ? 'warn' : 'ok',
      detail: !has('Ready')
        ? 'NotReady'
        : pressure
          ? 'Pressure'
          : o.spec?.unschedulable
            ? 'SchedulingDisabled'
            : 'Ready',
    };
  }
  if (kind === 'Event') return { status: o.type === 'Warning' ? 'warn' : 'ok', detail: o.reason ?? '' };
  if (kind === 'PersistentVolume' || kind === 'PersistentVolumeClaim')
    return {
      status: ['Failed', 'Lost'].includes(s.phase) ? 'err' : ['Pending', 'Released'].includes(s.phase) ? 'warn' : 'ok',
      detail: s.phase ?? '',
    };
  if (kind === 'Namespace') return { status: s.phase === 'Terminating' ? 'kill' : 'ok', detail: s.phase ?? '' };
  return { status: 'ok', detail: kind === 'Service' ? (o.spec?.type ?? '') : '' };
}
