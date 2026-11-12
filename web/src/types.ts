// Shared frontend contract. Feature code builds against these types.

export interface ApiResource {
  name: string; // plural, e.g. "deployments"
  singular: string;
  kind: string;
  group: string; // "" = core
  version: string;
  gvr: string; // "apps/v1/deployments" | "v1/pods"
  namespaced: boolean;
  shortNames: string[];
  verbs: string[];
}

export interface Column {
  name: string;
  type: string;
  format?: string;
  priority: number;
  description?: string;
}

/** One row of a resource table. `object` is the full k8s object (managedFields stripped). */
export interface Row {
  cells: any[];
  object: any;
  name: string;
  namespace?: string;
  uid: string;
}

export interface ClusterInfo {
  context: string;
  cluster?: string;
  user?: string;
  namespace: string;
  k8sVersion: string;
  cpu: number | null;
  mem: number | null;
}

/** Everything that can be pushed on the view stack. */
export type ViewSpec =
  | {
      kind: 'table';
      gvr: string;
      ns?: string; // overrides the global namespace ("all" for all)
      labelSelector?: string;
      fieldSelector?: string;
      ownerUid?: string; // client-side filter on ownerReferences
      title?: string; // breadcrumb/title suffix, e.g. "deploy/nginx"
    }
  | { kind: 'yaml'; gvr: string; ns?: string; name: string }
  | { kind: 'describe'; gvr: string; ns?: string; name: string }
  | { kind: 'edit'; gvr: string; ns?: string; name: string }
  | { kind: 'containers'; ns: string; pod: string }
  | {
      kind: 'logs';
      ns: string;
      pod: string;
      container?: string;
      previous?: boolean;
      allContainers?: boolean;
      /** Multi-pod mode: stream all pods matching this selector (`pod` is then only a label). */
      labelSelector?: string;
      /** Title override for multi-pod logs, e.g. "deploy/nginx". */
      title?: string;
    }
  | { kind: 'shell'; ns: string; pod: string; container?: string }
  | { kind: 'xray'; gvr: string; ns?: string }
  | { kind: 'pulses' }
  | { kind: 'aliases' }
  | { kind: 'contexts' }
  | { kind: 'text'; title: string; text: string };

/**
 * A key binding. Key syntax: lowercase key name with optional modifiers joined by "+":
 *   "d", "shift+d" (also matches "D"), "ctrl+d", "enter", "esc", "space", "up", "pgdn", "/", "?".
 */
export interface Binding {
  key: string;
  label: string;
  fn: () => void;
  hidden?: boolean; // don't show in header hints
  danger?: boolean; // shown in red in hints
}

export type FlashLevel = 'info' | 'warn' | 'error';

export interface AppApi {
  ctx: string; // kube context name, "_" = default
  ns: string; // current namespace, "all" for all namespaces
  setNs(ns: string): void;
  /** Most-recently used namespaces (for 1-9 favorites). */
  recentNs: string[];
  info: ClusterInfo | null;
  resources: ApiResource[];
  /** Resolve "po", "pods", "deploy", "deployments.apps", "Pod" ... */
  findResource(alias: string): ApiResource | undefined;
  byGvr(gvr: string): ApiResource | undefined;
  push(v: ViewSpec): void;
  pop(): void;
  /** Replace the whole stack with a single root view. */
  reset(v: ViewSpec): void;
  switchContext(ctx: string): void;
  flash(msg: string, level?: FlashLevel): void;
  /** Modal yes/no dialog. */
  confirm(msg: string, opts?: { danger?: boolean; title?: string }): Promise<boolean>;
  /** Modal text input; resolves null on cancel. */
  input(msg: string, initial?: string, opts?: { title?: string }): Promise<string | null>;
}

/**
 * Row action contributed for table views. Shown in header hints when `when(res)` is true.
 * `rows` = marked rows if any are marked, otherwise the row under the cursor.
 */
/**
 * Outcome of a row action. TableView clears marks on every target row except `failed` ones
 * (so the user can retry them) and refreshes immediately. Returning void = all succeeded.
 */
export interface ActionResult {
  failed?: Row[];
}

/** Permission an action needs; checked with SelfSubjectAccessReview before the key is offered. */
export interface ActionRequirement {
  verb: string; // e.g. "delete", "patch", "create"
  subresource?: string; // e.g. "scale", "exec", "log", "eviction"
  gvr?: string; // defaults to the table's resource, e.g. "batch/v1/jobs" for cronjob trigger
}

export interface RowAction {
  key: string;
  label: string;
  danger?: boolean;
  when: (res: ApiResource) => boolean;
  /** Permissions required; the action is hidden when any is denied. */
  requires?: ActionRequirement[];
  run: (app: AppApi, res: ApiResource, rows: Row[]) => void | ActionResult | Promise<void | ActionResult>;
}
