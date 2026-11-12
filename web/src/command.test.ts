import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseCommand } from './command';

const cases: [string, Record<string, string>][] = [
  [':po kube-system', { name: 'po', namespace: 'kube-system' }],
  [':po -n demo', { name: 'po', namespace: 'demo' }],
  [':po -A', { name: 'po', namespace: 'all' }],
  [':po all', { name: 'po', namespace: 'all' }],
  [':po -l app=x', { name: 'po', labelSelector: 'app=x' }],
  [":po -l 'app in (x, y),tier!=db'", { name: 'po', labelSelector: 'app in (x, y),tier!=db' }],
  [':po -l "app notin (x, y)"', { name: 'po', labelSelector: 'app notin (x, y)' }],
  [':po app=x', { name: 'po', labelSelector: 'app=x' }],
  [':po /nginx.*', { name: 'po', filter: 'nginx.*' }],
  [':po /!nginx', { name: 'po', filter: '!nginx' }],
  [':po -f ngx', { name: 'po', filter: '-f ngx' }],
  [':po @prod', { name: 'po', context: 'prod' }],
  [':ns demo', { name: 'ns', namespace: 'demo' }],
  [':namespace demo', { name: 'namespace', namespace: 'demo' }],
  [':ctx name', { name: 'ctx', context: 'name' }],
  [
    ':po @prod -n demo -l "app in (x, y)" /!fail',
    { name: 'po', context: 'prod', namespace: 'demo', labelSelector: 'app in (x, y)', filter: '!fail' },
  ],
  [':xray deploy -A', { name: 'xray', topic: 'deploy', namespace: 'all' }],
  [':po -l app -f "ng x"', { name: 'po', labelSelector: 'app', filter: '-f ng x' }],
];
for (const [input, expected] of cases) test(input, () => assert.deepEqual(parseCommand(input), expected));
for (const input of [
  ':po -n',
  ':po -l',
  ':po -f',
  ':po -wat',
  ':po @',
  ':po /',
  ':po demo typo',
  ':po -n demo -A',
  ':po -n /regex',
  ":po -l 'app in (x,y)",
  ':ctx a b',
  ':pulses demo',
  ':po /x -f y',
  ':po app=x typo extra',
]) {
  test(`reject ${input}`, () => assert.throws(() => parseCommand(input)));
}
test('blank command', () => assert.equal(parseCommand('  '), null));
