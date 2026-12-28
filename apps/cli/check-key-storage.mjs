// Saves and reads back a made-up key with this system's real key storage. For CI only: it uses the real home folder.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

if (!process.env.CI) throw new Error('This check is only for CI, because it sets up and removes the key manager.');

const bin = path.join(import.meta.dirname, 'bin', 'zepher.js');
const zepher = (args, input = '') => {
  const res = spawnSync(process.execPath, [bin, ...args], { input, encoding: 'utf-8' });
  console.log(`zepher ${args[0]} ${args[1]}: exit ${res.status}`);
  return res;
};
const expected = { darwin: 'macos-keychain', win32: 'windows-dpapi' }[process.platform];

const setup = zepher(['key', 'setup', '--json']);
assert.equal(setup.status, 0, setup.stdout);
assert.equal(JSON.parse(setup.stdout).holder, expected);
assert.equal(zepher(['key', 'add', 'MADE_UP', '--global', '--json'], 'made-up-value').status, 0);
assert.equal(JSON.parse(zepher(['key', 'status', '--json']).stdout).state, 'unlocked');
assert.equal(zepher(['run', '--global', '--keys', 'MADE_UP', '--', process.execPath, '-e', 'process.exit(process.env.MADE_UP === "made-up-value" ? 0 : 1)']).status, 0);
assert.equal(zepher(['key', 'uninstall', '--yes', '--no-backup', '--json']).status, 0);
assert.equal(JSON.parse(zepher(['key', 'status', '--json']).stdout).state, 'not_set_up');
