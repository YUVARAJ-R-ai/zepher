# Current Context for audit-fixes

## Project Overview
# Project Facts

Name: zepher-cli
Language: TypeScript (ESM)
Runtime: Node.js (>= 20.19.0)
Architecture: Modular Monorepo (pnpm workspaces)
Bundler: esbuild (standalone CLI distribution)
Testing: Vitest (23 test suites, 247 tests)
Package Distribution: npm (zepher-cli@0.4.0)
Supported Agent Targets: Cursor (.cursorrules, .cursor/rules/*.mdc, .cursor/mcp.json), Claude Code (CLAUDE.md, .mcp.json), Gemini/Antigravity (.gemini/rules/), Windsurf (.windsurfrules), GitHub Copilot (.github/copilot-instructions.md)

## Architecture Notes
# Architecture

- Core Engine: `@zepher/core` handles state resolution, two-tier inheritance, checksum safety, Team Vault & Asset Hub, and hooks runner.
- Compiler & Adapters: `@zepher/adapters` compiles unified state to vendor configurations, provides file watching, and drift verification.
- Packages: `@zepher/memory`, `@zepher/tasks`, `@zepher/decisions`, `@zepher/sessions`, `@zepher/skills`, `@zepher/context`, `@zepher/mcp`.
- CLI Entrypoint: `apps/cli` bundled via esbuild to `apps/cli/dist/index.js` with external dependencies (`commander`, `chalk`, `yaml`, `@inquirer/prompts`, `@modelcontextprotocol/sdk`).

## [2026-09-08T16:35:08.054Z]
Skills support YAML frontmatter versioning, lockfile tracking, zepher skill update for upstream synchronization, and zepher skill pin/unpin for project-level version freezing

## Constraints
# Constraints


## [2026-12-28T19:47:40.530Z]
Damaged state files (skill list, asset list, hooks) must raise an error. Never read them as empty, because the next save would wipe them.

## Conventions
# Conventions

- Always use TypeScript for all packages in the monorepo.
- Monorepo packages use `workspace:*` dependency references.
- All packages compile with `tsc -b` and the CLI is bundled with `npm run bundle` (esbuild).
- Maintain pre-commit hook verification via `zepher hook run pre-commit`.
- Use conventional commits (`feat:`, `fix:`, `chore:`, `docs:`) with semantic release numbering.
- After substantial changes, generate context with `zepher context` and handoffs with `zepher handoff`.

## [2026-09-03T03:51:07.586Z]
Always use TypeScript for new packages


## [2026-12-28T19:47:40.322Z]
Notes (rules, tasks, handoffs) are written with writeNewFile from core, which never replaces a file. Names that come from users or files go through isSafeName before they become a path.

## Active Tasks
(No active tasks. Create one with `zepher task create <name>`)

## Recent Architecture Decisions
- **ADR-0003: Key manager on age, with the main key in the login keyring** (Accepted)
- **ADR-0002: Bundle CLI with esbuild for standalone npm distribution** (Accepted)
- **ADR-0001: Use Nextjs App Router** (Proposed)

## Recent Work & Handoffs
**Latest session handoff (2026-12-28T19-47):**

# Agent Handoff - 2026-12-28T19-47

## Objective
Fix every finding of the full code audit

## Completed
All 20 findings and the small extras, with tests. Branch fix/audit-findings, on top of feat/key-manager (PR #14). Not pushed.

## Current State
- **Branch**: `fix/audit-findings`
- **Recent Commits**:
- `cdeb1c5 (HEAD -> refs/heads/fix/audit-findings) fix: close the findings of the full code audit`
- `da09a22 (refs/remotes/origin/feat/key-manager, refs/heads/feat/key-manager) fix(docs): make the fake zepher runnable in fresh copies`
- `f22c992 feat(vault): open a team vault with one key per person`

## Repository State
- Branch: `fix/audit-findings`
- Uncommitted files: 1 modified/untracked file(s)

## Next Steps
Consult active backlog or check project goals.
