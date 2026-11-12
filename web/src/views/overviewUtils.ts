import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { Binding } from '../types';

/** Poll serially while a view is active; discard replies after it is covered or replaced. */
export function useSnapshot<T>(path: string, active: boolean) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setData(null);
    setError(null);
  }, [path]);
  useEffect(() => {
    if (!active) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const value = await api<T>(path);
        if (alive) {
          setData(value);
          setError(null);
        }
      } catch (e: any) {
        if (alive) setError(e.message);
      }
      if (alive) timer = setTimeout(load, 5000);
    }
    void load();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [path, active]);
  return { data, error };
}

export function useListCursor(ids: string[]) {
  const [selected, setSelected] = useState<string>();
  const [position, setPosition] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);
  const found = selected ? ids.indexOf(selected) : -1;
  const cursor = found >= 0 ? found : Math.max(0, Math.min(position, ids.length - 1));
  function select(i: number) {
    const next = Math.max(0, Math.min(ids.length - 1, i));
    setPosition(next);
    setSelected(ids[next]);
  }
  useEffect(() => {
    scroller.current?.querySelector(`[data-row="${cursor}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [cursor, ids[cursor]]);
  const page = Math.max(1, Math.floor((scroller.current?.clientHeight ?? 400) / 22) - 2);
  const bindings: Binding[] = [
    ...['j', 'down'].map((key) => ({ key, label: 'Down', hidden: true, fn: () => select(cursor + 1) })),
    ...['k', 'up'].map((key) => ({ key, label: 'Up', hidden: true, fn: () => select(cursor - 1) })),
    ...['g', 'home'].map((key) => ({ key, label: 'Top', hidden: true, fn: () => select(0) })),
    ...['shift+g', 'end'].map((key) => ({ key, label: 'Bottom', hidden: true, fn: () => select(ids.length - 1) })),
    ...['pgdn', 'ctrl+f'].map((key) => ({ key, label: 'Page Down', hidden: true, fn: () => select(cursor + page) })),
    ...['pgup', 'ctrl+b'].map((key) => ({ key, label: 'Page Up', hidden: true, fn: () => select(cursor - page) })),
  ];
  return { cursor, select, scroller, bindings };
}
