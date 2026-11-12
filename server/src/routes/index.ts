import type { Register } from '../app.js';
import core from './core.js';
import logs from './logs.js';
import exec from './exec.js';
import actions from './actions.js';

export const routes: Register[] = [core, logs, exec, actions];
