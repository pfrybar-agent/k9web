// Keyboard plumbing: key normalization and per-view binding registration.
import { createContext, useContext, useEffect, useRef } from 'react';
import type { Binding } from './types';

/** Normalize a KeyboardEvent to binding syntax: "ctrl+d", "shift+d", "enter", "space", "/". */
export function keyOf(e: KeyboardEvent): string {
  const map: Record<string, string> = {
    Enter: 'enter',
    Escape: 'esc',
    ' ': 'space',
    ArrowUp: 'up',
    ArrowDown: 'down',
    ArrowLeft: 'left',
    ArrowRight: 'right',
    PageUp: 'pgup',
    PageDown: 'pgdn',
    Home: 'home',
    End: 'end',
    Tab: 'tab',
    Backspace: 'backspace',
    Delete: 'delete',
  };
  let k = map[e.key] ?? e.key;
  const mods: string[] = [];
  if (e.metaKey) mods.push('meta');
  if (e.ctrlKey) mods.push('ctrl');
  if (e.altKey) mods.push('alt');
  if (k.length === 1) {
    // Letters: uppercase => shift+letter. Symbols already encode shift.
    if (/[A-Z]/.test(k)) {
      mods.push('shift');
      k = k.toLowerCase();
    } else if (e.ctrlKey && /[a-z]/i.test(k)) k = k.toLowerCase();
  } else if (e.shiftKey) mods.push('shift');
  return [...mods, k].join('+');
}

/** Display form used in hints: "ctrl+d" -> "<ctrl-d>", "shift+d" -> "<shift-d>". */
export function keyLabel(k: string): string {
  return `<${k.replace(/\+/g, '-')}>`;
}

export interface ViewHostCtx {
  id: number;
  active: boolean;
  /** Current "/" filter for this view ('' when none). */
  filter: string;
  setFilter(f: string): void;
  register(id: number, b: Binding[]): void;
}

export const ViewHost = createContext<ViewHostCtx>({
  id: 0,
  active: true,
  filter: '',
  setFilter: () => {},
  register: () => {},
});

export const useViewHost = () => useContext(ViewHost);

/**
 * Register key bindings for the current view. Bindings are active only while the view is on
 * top of the stack and are shown in the header. Pass a fresh array each render; handlers always
 * see the latest closure.
 */
export function useViewKeys(bindings: Binding[]) {
  const host = useViewHost();
  const ref = useRef(bindings);
  ref.current = bindings;
  const sig = bindings.map((b) => `${b.key}:${b.label}:${b.hidden ? 1 : 0}:${b.danger ? 1 : 0}`).join('|');
  useEffect(() => {
    host.register(
      host.id,
      ref.current.map((b, i) => ({ ...b, fn: () => ref.current[i]?.fn() })),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig, host.id, host.active]);
}
