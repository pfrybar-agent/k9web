// Share the pure pod model with the backend; keep enumeration/default rules in one place.
export { podContainers, defaultContainer, shellContainers } from '../../server/src/containers';
export type { PodContainer, ContainerKind } from '../../server/src/containers';
