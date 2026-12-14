# AGENTS.md 维护规范

> `AGENTS.md` 会在每个任务开始时自动加载，每个 token 都会重复占用上下文和注意力。它只承担任务索引职责，具体规则写在版本化文档中。本文件规定 `AGENTS.md` 的增删流程、审计、证据边界和机械校验。

## 1. 定位与约束

`AGENTS.md` 只允许四类内容：

- 项目是什么（2–3 句）
- 每次任务都必须遵守的硬约束
- 任务到文档的路由
- 完成检查的入口

约束：

- 目标一屏内读完，行数上限 80 行，由 §6 的机械检查强制。
- 必需二级标题：`## Non-negotiables`、`## Task routing`。
- 所有本地链接必须指向真实文件。
- 细节写入对应文档：代码规范放 [CODING_CONVENTIONS.md](CODING_CONVENTIONS.md)，工作流放 [DEVELOPMENT_PRINCIPLES.md](DEVELOPMENT_PRINCIPLES.md)，宿主契约放 [HOST_OBLIGATIONS.md](HOST_OBLIGATIONS.md)，复盘模板放 [templates/INCIDENT-REVIEW.md](templates/INCIDENT-REVIEW.md)。
- [CLAUDE.md](../CLAUDE.md) 只作兼容入口，指向 `AGENTS.md`，不复制规则。

## 2. 内容归属

| 内容                             | 放 `AGENTS.md`           | 正确位置                                                                                             |
| -------------------------------- | ------------------------ | ---------------------------------------------------------------------------------------------------- |
| 项目一句话或边界                 | 是，2–3 句               | —                                                                                                    |
| 每次任务都必须遵守的硬约束       | 是，最多约 6 条          | —                                                                                                    |
| 任务路由                         | 是，一行任务对应一份文档 | —                                                                                                    |
| 完成检查入口                     | 是，一行链接             | —                                                                                                    |
| 代码风格、日志、类型、lint       | 否                       | [CODING_CONVENTIONS.md](CODING_CONVENTIONS.md)                                                       |
| 工作流、提交、历史、验证         | 否                       | [DEVELOPMENT_PRINCIPLES.md](DEVELOPMENT_PRINCIPLES.md)                                               |
| Git 钩子、历史重写、提交范围验证 | 否                       | [maintenance/GIT.md](maintenance/GIT.md)                                                             |
| 发布准备、前端门禁、线上资产核对 | 否                       | [maintenance/RELEASE.md](maintenance/RELEASE.md)                                                     |
| 架构、背景、历史                 | 否                       | `docs/` 或本地案例                                                                                   |
| 测试步骤、GUI 验收               | 否                       | [CONTRIBUTING.md](CONTRIBUTING.md#测试)                                                              |
| 单次事故的特殊规则               | 否                       | [INCIDENT-REVIEW.md](templates/INCIDENT-REVIEW.md)，反复出现后再把通用部分升级为文档规则             |
| 提交信息细节                     | 否                       | [DEVELOPMENT_PRINCIPLES.md §7](DEVELOPMENT_PRINCIPLES.md#7-提交信息)，`AGENTS.md` 只保留一行格式约束 |

判断顺序：

1. 这条规则每次任务都适用吗？否，则写入对应文档，并在路由表加一行。
2. 删掉后 Agent 会失去关键入口吗？是，则保留为指针或硬约束。否，则删除。
3. 这条规则能从仓库现状推断吗？是，则不写。
4. 有证据说明它防止了真实失败吗？否，则先不写，等有事故或评审记录再固化。

## 3. 变更流程

从维护任务和已发生的错误出发。先找出出错的操作入口，再决定是改脚本、补测试，还是给维护者增加判断依据。能自动判定的约束要同时验证一次真实错误和一次正常操作。需要人工判断时，写明由谁在何时检查什么证据。

例如，构建会重新生成缺失文件，单看构建成功会漏掉未提交的声明。把 `check:generated` 放在构建之前，用过期样本和同步样本分别验证。涉及授权时，脚本只能核对本地记录，仍需维护者核对用户原话和操作范围。

新增或修改 `AGENTS.md` 时：

1. 判断内容属于硬约束、路由、项目概述还是细节。细节先写入目标文档。
2. 新增或修改硬约束时，说明它防止的真实失败，在 `agent/rules.json` 登记规则 id、范围、来源、状态，以及强制方式、判断记录或 pending slice，按 §6 重新生成 §4 的矩阵，并检查旧规则是否重复或过时。合并重复内容，删去可直接推断或已经过期的规则，尽量保持总行数不增长。
3. 新增路由前确认目标文件存在且标题锚点有效，不写“先读全部文档”式指令。
4. 按 §6 运行机械检查。
5. 提交信息使用 `docs(agents): ...`，说明为什么改、新增了什么、删除了什么。

不允许：

- 因一次对话不顺就把整段工作流粘进 `AGENTS.md`。
- 在 `AGENTS.md` 重复 `docs/` 已有的规则。
- 绕过检查或为通过检查删除必需章节。
- 把 `CLAUDE.md` 填成第二份规则清单。
- 绕过 `agent/rules.json` 手改 §4 的生成矩阵，或在修改规则 id 后不更新注册表。

## 4. 审计与规则生命周期

触发审计的时机：

- 每次修改 `AGENTS.md`
- 每次发布前
- Agent 连续两次犯同一类错误，或反复忽略某条路由
- 路由目标文档被移动、重命名或删除

审计清单：

- [ ] §6 的机械检查通过。
- [ ] 每条 non-negotiable 仍对每次任务适用，并对应真实失败。
- [ ] 路由表中的文档都存在，路由具体，没有“先读全部文档”式指令。
- [ ] 没有可推断、过期或重复的规则。删掉后行为不会退化的规则应删除。
- [ ] 细节都在对应文档中，`AGENTS.md` 只保留入口和硬约束。
- [ ] `CLAUDE.md` 仍是指向 `AGENTS.md` 的兼容入口。
- [ ] 规则登记与生成矩阵一致，本次变更的提交信息说明了增删理由。

以下矩阵由 `agent/rules.json` 生成。修改注册表后按 §6 重新生成，不手改：

<!-- BEGIN GENERATED RULE MATRIX (source: agent/rules.json; regenerate: pnpm gen:rule-matrix) -->
<!-- prettier-ignore -->
| Rule | Scope | Summary | Enforcement | Status | Source |
| --- | --- | --- | --- | --- | --- |
| R1 | all-commits | Every commit independently passes tsc --noEmit, lint:check, test:node, build and test --no-watch; never validate only the final tip. | pending: S6 manual `pnpm verify:commit-range --range <base>..<head> --full` per commit (`--fast` is only a pre-check; full requires explicit acceptance, exported Zotero binary and building submodules, not pre-existing assets in the main repo); real CI checks only the tip and pre-commit hooks can be bypassed (--no-verify / BANYAN_WIP=1) | pending | AGENTS.md#non-negotiables |
| R2 | history-rewrite | Do not rewrite released history or move release tags; before rewriting unreleased history ask the user, state what changes and why, keep a backup and verify the final tree. | pending: S1/S2 | pending | AGENTS.md#non-negotiables |
| R3 | all-commits | Commit messages use a short imperative subject (72 chars max), a blank line, and a wrapped bullet body explaining what changed and why. | check:commit-msg (hook:commit-msg, ci:commit-range); proof: commitMessageSelfTest; check:pr-template (ci:lint); proof: prTemplateSelfTest; check:history (ci:push-range); proof: historySelfTest | enforced | AGENTS.md#non-negotiables |
| R4 | non-obvious-decisions | Research host source, official docs and mature products before non-obvious architecture, API or compatibility decisions; compare alternatives and record the decision before implementing. | judgment: maintainer | judgment | AGENTS.md#non-negotiables |
| R5 | all-commits | Keep commits atomic and the worktree clean; do not commit generated or untracked noise. | pending: S2/S3 | pending | AGENTS.md#non-negotiables |
| R6 | irreversible-operations-and-claims | Irreversible operations (push, tag moves, releases, deleting ignored data) require explicit user authorization; any verified claim needs a receipt; start tasks from the routed documents. | pending: S3/S4/S6 | pending | AGENTS.md#non-negotiables |
| R-M1 | meta | The rule registry is a single source of truth: every registered rule resolves to a check, a judgment record, or a named pending slice, and the generated matrix must match it. | check:rules (hook:pre-commit, ci:lint); proof: rulesSelfTest | enforced | agent/rules.json |
| R-M2 | meta | The proof ledger is complete: every enforced non-meta rule has a proof whose negative test exists and whose expected failure is recorded. | check:proofs (hook:pre-commit, ci:lint); proof: proofsSelfTest | enforced | agent/check-proofs.json |

<!-- END GENERATED RULE MATRIX -->

> 规则 id、范围、摘要、强制方式、状态和来源以 `agent/rules.json` 为唯一来源，矩阵只由生成器写入。`AGENTS.md` 保留规则正文，不复制这些元数据。`pending` 仅说明尚未全面自动化，不代表规则失效。R1 仍是硬要求，每个提交独立通过五门。静态登记与人工判断的区别见 §6。

## 5. 证据与来源边界

§3 的维护方法参考 poteto 在 pstack 中记录的[纠错流程](https://github.com/cursor/plugins/blob/main/pstack/skills/correct/SKILL.md)与[交付验证](https://github.com/cursor/plugins/blob/main/pstack/docs/guide/06-verify-and-ship.md)。在 Banyan 中，先让日常操作走过检查，再用原有故障和正常路径分别复验。授权、发布和宿主验收仍按本项目的规则执行。

这些来源支持 `AGENTS.md` 采用小索引、少量硬约束、具体路由和按需检索：

- OpenAI Codex 文档：`AGENTS.md` 保持精简，只放构建、测试、评审期望和仓库约定等每次需要的内容，细节按任务检索。
  <https://learn.chatgpt.com/docs/customization/overview.md>
- OpenAI Harness 团队经验与 AgentPatterns 整理：大而全的 `AGENTS.md` 会造成上下文拥挤、注意力稀释和快速过期，建议使用指针地图，配合 `docs/`、链接校验和文档巡检。
  <https://raw.githubusercontent.com/agentpatterns-ai/website/refs/heads/main/instructions/agents-md-as-table-of-contents.md>
- Anthropic 上下文工程指南：上下文是有限的注意力预算，主张最小高信号 token、just-in-time 检索和渐进式披露。
  <https://www.anthropic.com/research/effective-context-engineering-for-ai-agents>
- IFScale（NeurIPS 2025）：500 条同时指令下最佳模型仅 68% 遵循率，前面的指令更容易被遵循，指令密度会降低单条规则的可靠性。
  <https://arxiv.org/abs/2507.11538>
- Claude Code 最佳实践：像维护代码一样维护 `CLAUDE.md`，删除可推断或已经做对的规则，并通过观察行为验证修改。
  <https://code.claude.com/docs/en/best-practices>
- ETH Zurich 的 `AGENTS.md` 研究（边界条件）：上下文文件会增加推理成本，仓库概览未必提升成功率，LLM 生成的文件甚至可能略有负面效果，指针地图依赖 Agent 实际打开链接。
  <https://arxiv.org/abs/2602.11988>

边界：这些来源支持小索引和具体路由的设计方向，不能证明任意规则都会被遵循。上下文文件会增加成本，索引效果取决于 Agent 是否打开路由目标，因此需要保留少量真正关键的硬约束，并保持路由具体、可验证。外部资料只是设计依据，仓库约束以 `AGENTS.md`、`agent/rules.json` 和本文件为准。

## 6. 静态检查与人工判断

### 6.1 机械检查

`pnpm check:agents`（`scripts/checkAgentsDoc.mjs`）检查：

- `AGENTS.md` 不超过 80 行
- 必需的二级标题存在
- `AGENTS.md` 中所有本地 Markdown 链接在去掉锚点、解码 URL 后能解析到真实文件
- `CLAUDE.md` 包含对 `AGENTS.md` 的引用

`pnpm check:rules`（`scripts/checkRules.mjs`）检查：

- `agent/rules.json` 符合 schema
- `AGENTS.md` 的规则 id 与 `agent/rules.json` 的非 meta 规则一致
- `enforced` 规则绑定已登记的检查、入口和 proof
- `pending` 规则给出 slice，`judgment` 规则给出 owner、why 和 trigger
- §4 的生成矩阵与 `agent/rules.json` 一致

`pnpm check:proofs`（`scripts/checkProofs.mjs`）检查 `agent/check-proofs.json` 的结构、证明条目与规则的双向引用、测试文件路径及预期失败信息。

`pnpm check:agents`、`pnpm check:rules` 和 `pnpm check:proofs` 已纳入 `pnpm lint:check`，提交钩子和 CI 都会执行。`pnpm gen:rule-matrix` 按 `agent/rules.json` 重写 §4 的矩阵块。失败时修改文档、`agent/rules.json` 或目标文件，不跳过检查。

### 6.2 登记检查与人工判断

静态检查验证登记结构、规则 id、绑定关系和生成矩阵。检查通过说明每条规则都声明了强制方式、判断入口或 pending slice，登记之间保持一致。

静态检查不执行逐提交五门，不验证路由目标内容是否仍准确，也不判断修复位置、调研是否充分、决策记录和复盘质量。`enforced` 只表示规则绑定了已登记的检查和 proof，检查效果仍要通过实际运行测试确认。`judgment` 规则由维护者按触发条件评估。

`pending` 规则仍是必须遵守的要求，只表示强制方式尚未全面自动化。R1 是硬要求，每个提交独立通过五门。它的自动化覆盖仍不完整：本地钩子可被绕过，CI 只检查新增提交集的消息与历史，代码检查仅针对当前 checkout，不能证明每个 SHA。完整范围验证按 [maintenance/GIT.md](maintenance/GIT.md) 人工执行。

## 7. 维护记录

`AGENTS.md` 的逐次变化以提交历史为准。规则级 id、范围、来源、强制方式、状态和 pending slice 记录在 `agent/rules.json`，并在 §4 生成展示。审计时机和清单见 §4。删除规则时，在提交信息中说明删了什么以及为什么可以删，不静默消失。
