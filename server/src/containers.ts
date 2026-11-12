/** One enumeration for pod views, pickers, exec defaults and log aggregation. */
export type ContainerKind = 'regular' | 'init' | 'ephemeral';

export interface PodContainer {
  name: string;
  kind: ContainerKind;
  spec: any;
  status: any;
}

export function podContainers(pod: any): PodContainer[] {
  const groups = [
    ['regular', 'containers', 'containerStatuses'],
    ['init', 'initContainers', 'initContainerStatuses'],
    ['ephemeral', 'ephemeralContainers', 'ephemeralContainerStatuses'],
  ] as const;
  return groups.flatMap(([kind, specs, statuses]) => {
    const states = new Map<string, any>((pod?.status?.[statuses] ?? []).map((s: any) => [s.name, s]));
    return (pod?.spec?.[specs] ?? []).map((spec: any) => ({
      name: spec.name,
      kind,
      spec,
      status: states.get(spec.name),
    }));
  });
}

/** k9s only accepts a default annotation naming a regular container. */
export function defaultContainer(pod: any): string | undefined {
  const name = pod?.metadata?.annotations?.['kubectl.kubernetes.io/default-container'];
  return podContainers(pod).find((c) => c.kind === 'regular' && c.name === name)?.name;
}

/** Shell picker order matches fetchContainers(false): regular, sidecars, ephemeral. */
export function shellContainers(pod: any): PodContainer[] {
  return podContainers(pod).filter((c) => c.kind !== 'init' || c.spec.restartPolicy === 'Always');
}
