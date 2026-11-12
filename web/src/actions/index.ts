import type { RowAction } from '../types';
import pod from './pod';
import workload from './workload';

/**
 * Row actions contributed by feature modules. Reserved keys owned by TableView (do not reuse):
 * enter, d, y, e, space, j, k, g, shift+g, up, down, pgup, pgdn, home, end, ctrl+f, ctrl+b, ctrl+w, ctrl+\,
 * 0-9, esc, ":", "/", "?", and sort keys shift+n/a/s/r/t/c/m/i/o.
 */
export const rowActions: RowAction[] = [...pod, ...workload];
