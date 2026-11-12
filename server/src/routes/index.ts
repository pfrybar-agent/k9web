import type { Register } from '../app.js';
import core from './core.js';
import authz from './authz.js';
import logs from './logs.js';
import exec from './exec.js';
import actions from './actions.js';
import xray from './xray.js';
import pulses from './pulses.js';

export const routes: Register[] = [core, authz, logs, exec, actions, xray, pulses];
