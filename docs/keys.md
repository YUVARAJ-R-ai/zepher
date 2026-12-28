# Keys

Keep API keys in one place and use them without a plain `.env`.

## Start and stop

```bash
zepher key setup       # safe to run again: the second time changes nothing
zepher key uninstall   # offers a backup first, then removes everything it made
```

Setup makes a main key and puts it in your login keyring (Linux keyring, macOS keychain, or a file locked to your Windows account). Without a keyring it uses a file only you can read, and says so. `--no-keyring` picks the file yourself.

## Everyday use

```bash
zepher key add OPENAI_API_KEY --global     # hidden prompt; or: some-command | zepher key add NAME
zepher key add DATABASE_URL                # only for the project you are in
zepher key list
zepher run -- npm start                    # gets the project's own keys
zepher run --keys OPENAI_API_KEY -- node x.js   # name the keys, also for global ones
```

- If a key is both global and in the project, the project's wins.
- Global keys are only given to a program when you name them, so a program never gets more than it needs.
- If a key is missing or cannot be read, the program is not started.
- A moved or copied project folder must be approved once: `zepher key approve`.

## Move from an .env file

```bash
zepher key import .env                     # copies; .env stays as it is
zepher run -- npm start                    # try it
zepher key import .env --remove-original   # checks every key is saved, asks, then deletes .env
```

## Agents

No agent may use a key until you allow it:

```bash
zepher key allow OPENAI_API_KEY --agents claude,cursor     # or: all, none
```

Through MCP, agents can see names and status, and can ask for a command to be run with keys. They get back the exit code only. Output is thrown away because it could contain a key.

**What this does not do.** It stops accidents, not attacks. An agent or program running as you can pretend to be you, open the same keyring, or start a program that writes its keys to a file. Only allow agents you would trust with the key itself.

## Team vaults: one key per person

A team vault (`zepher vault`) can open with everyone's own key instead of one shared password. Then you can lock one person out without the others changing anything.

```bash
zepher key id                                      # each person sends you this; it is safe to share
zepher vault member add bob age1... --me ann       # the first time, it asks for the old shared password
zepher vault member remove bob
zepher vault member list
git add .zepher && git commit                      # share the change
```

- `seal` and `unseal` then need no password.
- A separate computer or a build server is a member too: run `zepher key setup --no-keyring` there and add its `zepher key id`.
- Agents on your own computer share your key. Use the agent rules above for them.
- A removed person may still have old copies, so replace the keys in the vault where you got them.
- Check changes to `.zepher/vault-access.json` in reviews: whoever is in that list can open the next version. Someone who can change your repository could also swap the vault.
- Everyone needs Zepher 0.4.0 or newer. Keep a backup of your key: uninstalling the key manager also takes away your way into these vaults.

## Backup

```bash
zepher key backup ~/zepher-keys.age
zepher key restore ~/zepher-keys.age       # brings back what is missing or damaged, never overwrites the rest
```

One file, locked with a password of your choice, holding the main key and all keys. Keep a copy on another device. Without the main key and without a backup, nobody can open your keys, including you.

You do not need Zepher to open it. With the standard `age` tool, `age -d zepher-keys.age` shows the main key (`identity`) and the locked values, and `age -d -i <file with the main key>` opens each value.

## When something is wrong

Every save goes to a new file first, is opened again as a check, and is then swapped in. The version before stays next to it as `.prev`, so a removed or replaced value remains there, locked, until the next change.

| Message | Do this |
|---|---|
| is damaged | `zepher key repair` goes back to the last good copy |
| main key is missing | `zepher key restore <backup file>` |
| keyring is locked | Unlock it, usually by logging in to your desktop |
| made by a newer Zepher | Update Zepher. The old one touches nothing |

One damaged project never affects global keys or other projects.

## Where things are

| Place | What |
|---|---|
| `~/.zepher/keys/` | Settings, `global.json`, and one file per project. Values are locked; names, dates, folders and agent rules are readable |
| Login keyring, entry "Zepher main key" | The main key |
| `<project>/.zepher/keys.json` | A random ID. No names or values, safe to commit |

When the format changes in a later version, that version must copy `~/.zepher/keys` aside before converting it.
