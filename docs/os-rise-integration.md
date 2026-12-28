# Building a Keys panel on Zepher

Everything a desktop panel needs. The panel and Zepher meet only at the command line: no shared code, no shared files. Do not read `~/.zepher`.

## Rules

1. Read stdout as JSON. Check `version` is `1` and `ok` is `true`.
2. Ignore fields you do not know. Within version 1, fields may be added but never change meaning or disappear.
3. Stop `list` and `status` after **2 seconds**. They normally take under 100 ms.
4. Allow `add`, `replace`, `remove` and `allow` **15 seconds**: they may wait for another save. Stopping one is safe; ask for the list again to see what happened.
5. Send values through stdin. Never put one in the command, a log or a file.
6. Never run these on the interface thread, and never let a failure close the panel.

No output or error ever holds a value, part of one, or a hash of one.

## Commands

### `zepher key list --json`

Global keys and the keys of all projects.

```json
{
  "version": 1,
  "ok": true,
  "keys": [
    {
      "name": "OPENAI_API_KEY", "scope": "global", "projectId": null, "project": null,
      "addedAt": "2026-01-05T09:00:00.000Z", "changedAt": "2026-01-05T09:00:00.000Z", "ageDays": 120,
      "agents": ["claude"]
    }
  ],
  "projects": [{ "id": "0123456789abcdef0123456789abcdef", "name": "demo-app", "folders": ["/home/me/demo-app"] }],
  "problems": []
}
```

- `scope`: `global` or `project`. If both have the same name, the project's is used there.
- `ageDays`: days since the value last changed.
- `agents`: `[]` means only the person, `["all"]` means every agent.
- `problems`: stores that could not be read. Show their `message`; the keys that were read are still good. Each has `code`, `message`, `scope`, `projectId`.
- Works while locked, and gives empty lists before setup.

### `zepher key status --json`

```json
{
  "version": 1,
  "ok": true,
  "state": "unlocked",
  "holder": "linux-keyring",
  "counts": { "global": 1, "project": 1 },
  "backup": { "madeAt": "2026-04-02T09:00:00.000Z", "outOfDate": true },
  "plainKeys": [{ "projectId": "0123…", "project": "demo-app", "file": "/home/me/demo-app/.env", "count": 2 }],
  "oldKeys": [{ "name": "OPENAI_API_KEY", "scope": "global", "projectId": null, "ageDays": 120 }],
  "oldAfterDays": 90,
  "vaults": [{ "projectId": "0123…", "project": "demo-app", "folder": "/home/me/demo-app", "outOfDate": [".env"], "problem": null }],
  "problems": []
}
```

| `state` | Meaning | Show |
|---|---|---|
| `not_set_up` | No key manager yet | "Set up keys", a button for `zepher key setup --json` |
| `unlocked` | Ready | The keys |
| `locked` | The login keyring is locked | The list, with adding turned off and "Unlock your keyring" |
| `main_key_missing` | The main key is gone from this computer | "Restore your backup": `zepher key restore <file>` in a terminal |
| `keyring_unavailable` | The keyring does not answer | "Keyring not running" |

- `holder`: `linux-keyring`, `macos-keychain`, `windows-dpapi`, `file`, or `null` before setup.
- `plainKeys`: `.env` files with entries that look like real keys. Only folders of known projects, and the folder the command runs in, are checked.
- `vaults`: only those out of date, or with a `problem` text.
- Checking never opens an unlock window.

### `zepher key add NAME --global --json` and `zepher key replace NAME --global --json`

Write the value to stdin, then close stdin. One line break at the end is dropped. For a project, use `--project <id>` instead of `--global`, with an `id` from `list`. A project's first key must be added from inside its folder: set the working directory and leave both options out.

```json
{ "version": 1, "ok": true, "name": "OPENAI_API_KEY" }
```

`add` refuses a name that exists with another value (`already_exists`); offer `replace` then. Names match `[A-Za-z_][A-Za-z0-9_]*`.

### `zepher key remove NAME --global --yes --json`

Ask the person first; `--yes` means you did. Same answer as `add`.

### `zepher key allow NAME --agents claude,cursor --global --json`

Sets who may use a key. Also accepts `all` and `none`. Answers `{ "version": 1, "ok": true, "name": "…", "agents": ["claude", "cursor"] }`.

### `zepher key setup --json`

Safe to repeat. Answers `{ "version": 1, "ok": true, "created": true, "holder": "linux-keyring" }`. It makes no backup here, so point to `zepher key backup <file>` in a terminal while `backup.madeAt` is `null`.

### `zepher key id --json`

The person's public key, to join a team vault. Safe to show and copy. Answers `{ "version": 1, "ok": true, "publicKey": "age1…" }`.

## Knowing when something changed

Start `zepher key watch` while the panel is open. It prints one JSON line at a time:

```json
{"version":1,"ok":true,"event":"ready"}
{"version":1,"ok":true,"event":"changed"}
```

On each `changed`, run `list` and `status` again. Ignore events you do not know. Stop it when the panel closes; it also stops by itself when its parent ends. It exits with 3 when there is no key manager, or when it is removed.

It is optional: nothing needs it to run. If it fails, refresh when the panel opens. It reports saved keys only. Locking the keyring or editing an `.env` or vault gives no event, so run `status` whenever the panel opens.

## Errors

With `--json`, errors are on stdout, and stderr is empty:

```json
{ "version": 1, "ok": false, "error": { "code": "locked", "message": "Your login keyring is locked. Unlock it and try again." } }
```

`message` is plain English and safe to show. Decide by `code`, never by its text.

| Exit | `code` | Meaning |
|---|---|---|
| 0 | | Worked |
| 1 | `unexpected` | Something else, such as a full disk |
| 2 | `usage` | Wrong name, empty value or missing option |
| 3 | `not_set_up` | Run setup first |
| 4 | `locked` | The keyring is locked |
| 5 | `not_found` | No such key, project or main key |
| 6 | `damaged` | A file is damaged: `zepher key repair` |
| 7 | `not_allowed` | Not for agents, or the folder is not approved |
| 8 | `busy` | Another save is taking long: try again |
| 9 | `newer_version` | Made by a newer Zepher: update |
| 10 | `already_exists` | That name has another value |
| 11 | `keyring_unavailable` | The keyring does not answer |
| 12 | `wrong_password` | Only from `restore` |

`zepher run` is different: it passes on the program's own exit code, and uses 125 when Zepher refused, 126 when the program could not start, and 127 when it was not found.

## What the panel should show when Zepher fails

| Case | How you notice | Show |
|---|---|---|
| Missing | The program cannot be started, or exit 127 | "Keys unavailable. Zepher is not installed." |
| Too old (before 0.4.0) | Exit 1, nothing on stdout | "Keys unavailable. Update Zepher." |
| Slow | No answer after 2 seconds: stop it | "Keys unavailable. Zepher did not answer." and a retry button |
| Crashed | Ended by a signal | "Keys unavailable." and a retry button |
| Bad or no JSON | Parsing fails, even with exit 0 | "Keys unavailable." and a retry button |
| Other `version` | `version` is not 1 | "Keys unavailable. Update OS Rise." |
| Error answer | `ok` is `false` | `error.message` |
| Locked | `state` is `locked` | See the `state` table |
| Damaged store | `problems` is not empty | The good keys, and the `message` |

Do not retry by yourself in a loop. Keep the last good list on screen, greyed out, if you have one. The rest of the desktop must carry on in every case.

## Testing without Zepher

[`docs/os-rise/fake-zepher`](os-rise/fake-zepher) answers like the real one but holds no keys. Point the panel at it and choose a case:

```bash
FAKE_ZEPHER=locked ./docs/os-rise/fake-zepher key status --json
```

| Mode | Case |
|---|---|
| `ok`, `empty` | Normal, and set up without keys |
| `not_set_up`, `locked`, `main_key_missing`, `keyring_unavailable` | The states above |
| `damaged` | One project store is damaged |
| `busy` | Reading works, saving fails with exit 8 |
| `newer` | Error answer, exit 9 |
| `old` | Zepher before the key manager |
| `slow` | Hangs for 30 seconds (`FAKE_ZEPHER_SECONDS` changes it) |
| `crash` | Ends by a signal |
| `badjson`, `noout`, `wrongversion` | Broken, empty and unknown answers |
| `missing` | Exit 127. Also test a path that does not exist |

In the other modes, `watch` prints `changed` every 5 seconds. Needs bash.
