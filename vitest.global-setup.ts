import fs from 'fs';
import os from 'os';
import path from 'path';

/** Runs before any test process starts, so no test can reach the real home folder or login keyring. */
export default function setup(): () => void {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'zepher-test-home-'));
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  for (const name of ['DBUS_SESSION_BUS_ADDRESS', 'XDG_RUNTIME_DIR', 'DISPLAY', 'WAYLAND_DISPLAY',
    'ZEPHER_VAULT_KEY', 'ZEPHER_AGENT', 'CLAUDECODE', 'GEMINI_CLI', 'CURSOR_AGENT']) delete process.env[name];
  // As a commit check, git passes the address of this repository along, and git commands in tests would change it.
  for (const name of Object.keys(process.env)) if (name.startsWith('GIT_')) delete process.env[name];
  return () => fs.rmSync(home, { recursive: true, force: true });
}
