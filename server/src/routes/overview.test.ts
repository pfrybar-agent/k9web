import assert from 'node:assert/strict';
import { test } from 'node:test';
import { containerHealth, health } from './health.js';
import { matchesSelector } from './xray.js';

test('service selectors never match every pod when absent or empty', () => {
  assert.equal(matchesSelector(undefined, { app: 'nginx' }), false);
  assert.equal(matchesSelector({}, { app: 'nginx' }), false);
  assert.equal(matchesSelector({ app: 'nginx' }, { app: 'busy' }), false);
  assert.equal(matchesSelector({ app: 'nginx' }, { app: 'nginx', tier: 'web' }), true);
});

test('set selectors require all label expressions and handle absent keys', () => {
  const selector = {
    matchLabels: { app: 'nginx' },
    matchExpressions: [
      { key: 'tier', operator: 'In', values: ['web'] },
      { key: 'debug', operator: 'DoesNotExist' },
      { key: 'track', operator: 'NotIn', values: ['canary'] },
      { key: 'app', operator: 'Exists' },
    ],
  };
  assert.equal(matchesSelector(selector, { app: 'nginx', tier: 'web' }), true);
  assert.equal(matchesSelector(selector, { app: 'nginx', tier: 'web', debug: 'false' }), false);
  assert.equal(matchesSelector(selector, { app: 'nginx', tier: 'web', track: 'canary' }), false);
  assert.equal(matchesSelector(selector, { app: 'nginx' }), false);
});

test('container startup and completed init containers are distinct from failures', () => {
  assert.equal(containerHealth({ state: { waiting: { reason: 'ContainerCreating' } } }).status, 'warn');
  assert.equal(containerHealth({ state: { waiting: { reason: 'CrashLoopBackOff' } } }).status, 'err');
  assert.equal(containerHealth({ state: { terminated: { exitCode: 0 } } }).status, 'done');
  assert.equal(containerHealth({ state: { terminated: { exitCode: 1 } } }).status, 'err');
});

test('running pods still fail on a crash loop and warn when not ready', () => {
  const pod = {
    spec: { containers: [{}] },
    status: {
      phase: 'Running',
      conditions: [],
      containerStatuses: [{ ready: false, state: { waiting: { reason: 'CrashLoopBackOff' } } }],
    },
  };
  assert.equal(health('Pod', pod).status, 'err');
  pod.status.containerStatuses = [{ ready: false, state: { waiting: { reason: 'ContainerCreating' } } }];
  assert.equal(health('Pod', pod).status, 'warn');
});

test('scaled-to-zero controllers and completed jobs count as healthy', () => {
  assert.equal(health('Deployment', { spec: { replicas: 0 } }).status, 'ok');
  assert.equal(health('Deployment', { spec: { replicas: 3 }, status: { readyReplicas: 1 } }).status, 'warn');
  assert.equal(health('Job', { status: { conditions: [{ type: 'Complete', status: 'True' }] } }).status, 'done');
  assert.equal(health('Job', { status: { conditions: [{ type: 'Failed', status: 'True' }] } }).status, 'err');
});

test('node readiness and pressure affect health independently of metrics availability', () => {
  assert.equal(health('Node', {}).status, 'err');
  assert.equal(health('Node', { status: { conditions: [{ type: 'Ready', status: 'True' }] } }).status, 'ok');
  assert.equal(
    health('Node', {
      status: {
        conditions: [
          { type: 'Ready', status: 'True' },
          { type: 'MemoryPressure', status: 'True' },
        ],
      },
    }).status,
    'warn',
  );
});
