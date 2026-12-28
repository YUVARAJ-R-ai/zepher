# Current Context for key-manager

## Project Overview
# Project Facts

Name: zepher-cli
Language: TypeScript (ESM)
Runtime: Node.js (>= 20.19.0)
Architecture: Modular Monorepo (pnpm workspaces)
Bundler: esbuild (standalone CLI distribution)
Testing: Vitest (20 test suites, 197 tests)
Package Distribution: npm (zepher-cli@0.3.1)
Supported Agent Targets: Cursor (.cursorrules, .cursor/rules/*.mdc, .cursor/mcp.json), Claude Code (CLAUDE.md, .claude.json), Gemini/Antigravity (.gemini/rules/), Windsurf (.windsurfrules), GitHub Copilot (.github/copilot-instructions.md)

## Architecture Notes
# Architecture

- Core Engine: `@zepher/core` handles state resolution, two-tier inheritance, checksum safety, Team Vault & Asset Hub, and hooks runner.
- Compiler & Adapters: `@zepher/adapters` compiles unified state to vendor configurations, provides file watching, and drift verification.
- Packages: `@zepher/memory`, `@zepher/tasks`, `@zepher/decisions`, `@zepher/sessions`, `@zepher/skills`, `@zepher/context`, `@zepher/integrations`, `@zepher/mcp`.
- CLI Entrypoint: `apps/cli` bundled via esbuild to `apps/cli/dist/index.js` with external dependencies (`commander`, `chalk`, `yaml`, `@inquirer/prompts`, `@modelcontextprotocol/sdk`).

## [2026-09-08T16:35:08.054Z]
Skills support YAML frontmatter versioning, lockfile tracking, zepher skill update for upstream synchronization, and zepher skill pin/unpin for project-level version freezing

## Constraints
# Constraints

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

## Active Tasks
(No active tasks. Create one with `zepher task create <name>`)

## Recent Architecture Decisions
- **ADR-0003: Key manager on age, with the main key in the login keyring** (Accepted)
- **ADR-0002: Bundle CLI with esbuild for standalone npm distribution** (Accepted)
- **ADR-0001: Use Nextjs App Router** (Proposed)

## Recent Work & Handoffs
**Latest session handoff (2026-12-28T09-22):**

# Agent Handoff - 2026-12-28T09-22

## Objective
Turn Zepher into the key manager for global and project keys, with a command-line interface for desktop panels

## Completed
Vault fixes (no empty or public password, unique names, conflict choice, comments and 600 kept, safe paths, no shared fingerprints); packages/keys on age with the login keyring; zepher key and zepher run; three MCP key tools; docs/keys.md, docs/os-rise-integration.md and a fake zepher for panel tests; ADR-0003

## Current State
- **Branch**: `feat/key-manager`
- **Recent Commits**:
- `33f0b12 (HEAD -> refs/heads/feat/key-manager) fix(vault): refuse weak passwords, stop key loss and add conflict choice`
- `38d7e8e (refs/remotes/origin/YUVARAJ-R-ai/feat-complete-board-tasks, refs/heads/YUVARAJ-R-ai/feat-complete-board-tasks) chore(context): correct stale counts, regenerate agent files and context for final fix wave`
- `13dec47 fix: exit non-zero on not-found and invalid CLI input, warn on default vault key`

## Repository State
- Branch: `feat/key-manager`
- Uncommitted files: 42 modified/untracked file(s)

## Next Steps
Consult active backlog or check project goals.
