# AGENTS.md

Banyan is a Zotero plugin that lets users write JavaScript citation styles. The plugin loads
style files from `<Zotero-data-dir>/banyan/`, evaluates them in a restricted sandbox, and renders
citations and bibliographies. The style runtime is `@banyan/core`; the Zotero host integration
lives in this repository.

This file is a task index, not a rules manual. Read only the document(s) routed for the current
task. Detailed rules live in those documents so this file stays small and high-signal.

## Non-negotiables

- **R1** Every commit must independently pass `npx tsc --noEmit`, `pnpm lint:check`,
  `pnpm test:node`, `pnpm build`, and `pnpm test --no-watch`. Never validate only the final
  tip.
- **R2** Do not rewrite released history or move release tags. Before rewriting unreleased
  history, ask the user, stating both what will change and why; keep a backup and verify the
  final tree.
- **R3** Commit messages: short imperative subject (72 characters max), blank line, then a
  bullet body wrapped at 72 characters explaining what changed and why.
- **R4** For non-obvious architecture, API, or compatibility decisions, research the host
  source, official docs, and mature products; compare alternatives and record the decision
  before implementing.
- **R5** Keep commits atomic and the worktree clean; do not commit generated or untracked
  noise.
- **R6** Irreversible operations (push, tag moves, releases, deleting ignored data) require
  explicit user authorization; any "verified" claim needs a receipt; start tasks from the
  routed documents.

## Task routing

| If the task involves...                               | Read                                                                                            |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Editing code (style, logs, types, lint, UI, TODOs)    | [CODING_CONVENTIONS.md](docs/CODING_CONVENTIONS.md)                                             |
| New features and feature records                      | [Feature workflow](docs/DEVELOPMENT_PRINCIPLES.md#新特性记录)                                   |
| Workflow, fix placement, commits, history, validation | [DEVELOPMENT_PRINCIPLES.md](docs/DEVELOPMENT_PRINCIPLES.md)                                     |
| Git operations, CI scope and per-SHA verification     | [GIT.md](docs/maintenance/GIT.md)                                                               |
| Zotero host/realm/window contracts                    | [HOST_OBLIGATIONS.md](docs/HOST_OBLIGATIONS.md)                                                 |
| Resource lifecycle, listener/observer/window cleanup  | [RESOURCE_LIFECYCLE.md](docs/RESOURCE_LIFECYCLE.md)                                             |
| Test strategy and real-GUI validation                 | [CONTRIBUTING.md §测试](docs/CONTRIBUTING.md#测试)                                              |
| Release, tags, submodules                             | [RELEASE.md](docs/maintenance/RELEASE.md)                                                       |
| Local HTTP integration (auth, routes, timeouts)       | [LOCAL_API.md](docs/integrations/LOCAL_API.md)                                                  |
| Persistent incident or architecture decision          | [INCIDENT-REVIEW.md](docs/templates/INCIDENT-REVIEW.md)                                         |
| Maintaining AGENTS.md or adding agent rules           | [AGENTS_MAINTENANCE.md](docs/AGENTS_MAINTENANCE.md)                                             |
| Style author contract, core, toolchain                | [Style Develop Tutorial](docs/Style%20Develop%20Tutorial.MD); `typings/`; `toolchain.lock.json` |
| Repository layout                                     | [CONTRIBUTING.md §代码归属](docs/CONTRIBUTING.md#代码归属)                                      |

Read a routed document fully only when its task applies. Do not preload the whole repository
documentation before starting a task.

When a change is complete, use the Definition of Done in
[DEVELOPMENT_PRINCIPLES.md §10](docs/DEVELOPMENT_PRINCIPLES.md#10-definition-of-done).
