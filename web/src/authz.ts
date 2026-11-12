import { useEffect, useState } from 'react';
import { api } from './api';
import type { ApiResource, RowAction } from './types';

interface Check {
  gvr: string;
  ns?: string;
  verb: string;
  subresource?: string;
}
interface Entry {
  allowed: boolean;
  expires: number;
}
const ttl = 30_000;
const cache = new Map<string, Entry>();
const pending = new Map<string, Promise<void>>();
const keyOf = (ctx: string, check: Check) => JSON.stringify([ctx, check]);

/** Optimistic during loading; refresh both granted and denied capabilities every 30s. */
export function useAllowed(
  ctx: string,
  res: ApiResource | undefined,
  ns: string | undefined,
  actions: RowAction[],
): (action: RowAction) => boolean {
  const [, render] = useState(0);
  const checksFor = (action: RowAction): Check[] =>
    (action.requires ?? []).map((requirement) => ({
      gvr: requirement.gvr ?? res?.gvr ?? '',
      ns: res?.namespaced && ns && ns !== 'all' ? ns : undefined,
      verb: requirement.verb,
      subresource: requirement.subresource,
    }));
  const unique = new Map<string, Check>();
  for (const action of actions)
    for (const check of checksFor(action)) {
      if (check.gvr) unique.set(keyOf(ctx, check), check);
    }
  const signature = JSON.stringify([...unique]);

  useEffect(() => {
    let active = true;
    async function refresh() {
      const entries: [string, Check][] = JSON.parse(signature);
      const missing = entries.filter(([key]) => (cache.get(key)?.expires ?? 0) <= Date.now());
      const fresh = missing.filter(([key]) => !pending.has(key));
      if (fresh.length) {
        const request = api<boolean[]>(`api/c/${encodeURIComponent(ctx)}/can`, {
          method: 'POST',
          body: fresh.map(([, check]) => check),
        })
          .then((allowed) => {
            fresh.forEach(([key], index) =>
              cache.set(key, { allowed: allowed[index] === true, expires: Date.now() + ttl }),
            );
          })
          .catch(() => {
            // A failed review cannot establish permission. Retry shortly; the API remains authoritative.
            fresh.forEach(([key]) => cache.set(key, { allowed: false, expires: Date.now() + 5000 }));
          })
          .finally(() => fresh.forEach(([key]) => pending.delete(key)));
        for (const [key] of fresh) pending.set(key, request);
      }
      await Promise.all(missing.map(([key]) => pending.get(key)));
      if (active) render((value) => value + 1);
    }
    void refresh();
    const timer = setInterval(() => {
      void refresh();
    }, 5000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [ctx, signature]);

  return (action) => checksFor(action).every((check) => cache.get(keyOf(ctx, check))?.allowed ?? true);
}

/** Either write method can support the editor; the server still enforces RBAC on save. */
export const editActions: RowAction[] = ['update', 'patch'].map((verb) => ({
  key: 'e',
  label: 'Edit',
  when: () => true,
  requires: [{ verb }],
  run: () => {},
}));
