# ADR-0003: Key manager on age, with the main key in the login keyring

## Status
Accepted

## Context
Zepher should keep global and project keys, on Linux, macOS and Windows, set up with one command. Later, one person or agent must be removable without changing everyone's password.

## Decision
- Lock each value with age, through its official JavaScript library (`age-encryption`).
- Keep all stores in `~/.zepher/keys`, one file per project. A project holds only a random ID in `.zepher/keys.json`; a new folder using that ID needs approval.
- Keep the main key in the login keyring, or in a file with mode 600 chosen at setup. Never fall back later.
- Team vaults keep their own format, so existing ones still open.

## Alternatives
- sops: a separate program every user would have to install first.
- Zepher's own AES envelopes: removing one person would mean designing our own key wrapping.

## Tradeoffs
Six small packages and Node 20.19 or newer.

## Consequences
- One key per person: a team vault gets a random password, locked with age for every member in `.zepher/vault-access.json`. Removing a member makes a new password; the others do nothing. Agents on one computer run as the same user, so separate keys would not hold them back; per-key rules cover them.
- `zepher key` and `zepher run` are a separate bundle, which keeps them fast and the rest independent of them.

## Date
2026-12-28
