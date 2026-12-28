#!/usr/bin/env node
// Key commands have their own small bundle: loading everything else would make them slow.
const args = process.argv.slice(2);
if (args[0] === 'key' || args[0] === 'run') {
  const { runKeyCli } = await import('../dist/keys.js');
  await runKeyCli(args);
} else {
  await import('../dist/index.js');
}
