# 开发原则与工作流

> 面向维护者和 Agent 的项目级工作原则。Agent 的硬约束见 [AGENTS.md](../AGENTS.md)，环境、架构和基础命令见 [CONTRIBUTING.md](CONTRIBUTING.md)。Git 操作细节见 [maintenance/GIT.md](maintenance/GIT.md)，发布与前端门禁细节见 [maintenance/RELEASE.md](maintenance/RELEASE.md)。

## 1. 适用范围与优先级

- 本文件适用于已发布历史之后的所有工作，没有默认例外。
- 约束优先级：用户当次指令 > `AGENTS.md` 硬约束 > 本文件 > 一般开发习惯。
- 仓库脚本和 [CONTRIBUTING.md](CONTRIBUTING.md) 规定环境与基础命令。Git 与发布操作按 [maintenance/GIT.md](maintenance/GIT.md) 和 [maintenance/RELEASE.md](maintenance/RELEASE.md) 执行。本文只规定何时做、为什么做以及必须满足的约束。
- `CONTRIBUTING.md` 面向人类开发者，Agent 只在任务需要时查阅。

## 2. 决策与记录

非显然的架构、API 或兼容性决策先调查再实现：

- 查阅宿主源码（Zotero 官方仓库或本地检出）、Zotero 官方文档、现有测试和文档，再参考成熟产品的同类做法。
- 至少比较两个方案，写清代价、收益、失败模式和放弃原因。
- 优先用模块作用域、纯数据和单向 API 解决结构问题，避免全局管理器或补丁层。
- 不为缺少源码证据的兼容需求增加分支或推测性抽象。
- 调研结论落盘。本地案例放本地工作区，需要长期共享的放 `docs/`。

### 新特性记录

每个新特性都要在本地工作区留下[特性文档](templates/FEATURE.md)，包括新增的维护工具。按实际行为判断，不能只看提交类型。同一特性的后续扩展更新原记录，保留改变决策的依据。已有的决策或事故记录可以引用，避免重复维护。

1. 开始时用 `pnpm feature:new FEATURE_NAME` 创建本地记录，名称用大写字母和下划线，命令会显示文件位置。已有记录直接更新。先写具体场景、问题、目标、非目标和验收条件。
2. 实现前核对插件、宿主、平台和外部参考项目。把可复查的代码事实与推断分开，标明版本和来源。不适用的方面说明原因。按同一标准比较备选方案的利弊和失败模式，记录最终选择及放弃其他方案的理由。
3. 交付前补全实现边界、修正经过、验收证据和遗留风险。延期事项遵守[待办约定](CODING_CONVENTIONS.md#todo-与延期条件)。执行 `pnpm check:feature FEATURE_NAME` 检查文件、章节编号、未填内容和三行待办格式。
4. 作者在交付说明或 PR 中概述决策和验证结果。维护者核对事实来源、备选方案的合理性、延期理由和验收覆盖。具体案例留在本地，CI 用临时样本验证检查器，无法据此证明某个特性已留档。

### 其他决策记录

其他决策使用 [templates/INCIDENT-REVIEW.md](templates/INCIDENT-REVIEW.md) 的“方案与决策”小节或独立 ADR/MADR，至少写明问题、约束、备选方案、选择理由、负面后果和验证方式。状态使用 `draft`、`accepted`、`implemented`、`superseded`。

## 3. 修复位置与提交顺序

### 3.1 判断归属

- 判断问题属于宿主（Zotero 窗口、bundle、数据目录）、核心（`@banyan/core`）还是工具层。
- 修复放在正确层的最早正确提交。同类修复合并到同一提交，不把已知问题带到最终 tip。
- 能用所有权、生命周期、可序列化边界等结构性修复解决的，避免用全局 token、WeakMap 或补丁层掩盖。

### 3.2 修复时机与提交自洽

- 已知缺陷先修，依赖它的特性从引入起使用修复后的 API。
- 不在旧模式上完成特性后再补修复提交。
- 未发布历史中发现的问题，重写对应提交，不在 tip 追加补丁。
- 每个提交自洽：功能、测试、类型、文档和生成产物在同一提交内一致。中间提交不能依赖最终 tip 通过门禁。

### 3.3 顺序与启用性工作

- 默认顺序为修复 → 重构 → 特性。重构提交只写结构变化，特性提交只写行为变化。
- 依赖方向优先于阶段顺序。日志、测试、构建、CI 等启用性工作可以为后续修复或特性让路，提前提交。
- 测试基础设施提交必须自包含，不引用未来才存在的代码或生成物，并在当时通过全部门禁。无法通过时先拆分到可独立验证。
- 为某个特性做的适配归入引入该特性的提交。新提交复用已建立的日志、测试和构建设施。
- 边界迁移默认采用增量方案，例如 Branch by Abstraction 或 Strangler Fig。公共契约无法新旧并存且明确不提供兼容别名时，才允许一次性原子提交。原子迁移必须在同一提交内完成代码、工具链 pin、生成产物、测试和文档，并用逐提交门禁和最终树 diff 证明完整适配。
- 默认顺序允许基于具体依赖关系或不可分割边界的例外，例外要写清原因。

## 4. 提交与历史

### 4.1 原子性

- 一个提交只做一件可描述的事。重构与行为变化分开。
- 每个提交在当时可构建、可测试、可回退。
- 基础设施提交与业务代码适用相同的格式、lint、类型和测试门禁，不因“只是基础设施”降低标准。
- 工作区保持干净。构建产物、生成文件和未跟踪噪声不进入无关提交。

### 4.2 历史边界

- 只重写未发布历史。已发布提交、发布 tag 和发布产物不可变。
- 重写前取得用户确认，说明将改动哪些提交和文件、影响范围、根因、为什么必须重写以及风险和回滚方式。
- 重写前保留备份分支。重写后的最终树核对与提交序列检查见 §6.3。
- 强推会让自动 push CI 进入 `mode=rewrite` 并跳过范围检查；重写前把修改合并为一次推送，强推后按
  [GIT.md](maintenance/GIT.md#授权强推后的必做验收)对每个重写的 release 显式 `workflow_dispatch` 并保留绿灯
  记录。自动 run 的跳过或较窄范围绿灯不能当作整条重写线通过。
- 默认不 push。推送、发布、tag 变更和不可逆操作的授权见 §5。

## 5. 授权与发布

- 推送、发布、移动或删除 tag、创建或覆盖 GitHub Release、删除被忽略的数据属于不可逆操作，必须取得用户明确授权。执行前说明将推送或发布的提交范围、tag 和产物。前端验证回执只证明验证结果，不构成推送或发布授权。
- 只在发布提交中修改 `CHANGELOG.md`，该提交使用 `chore(publish): release vX.Y.Z`。功能、修复和重构提交不更新它。
- 发布前核对 CHANGELOG 三项：
  - 完整性：本版本所有用户可见变更都有条目。
  - 准确性：描述与最终代码和行为一致，不保留未实现、已改动或过时的说法。
  - 有效性：commit hash 与 compare 链接在发布后都能解析，历史重写后逐项核对。
- 人工改写或合并条目时，在条目结尾用 `<!-- commits: 完整40位SHA 完整40位SHA -->` 引用该条目覆盖的用户可见提交，每个用户可见提交只引用一次。自动生成且 scope/description 对应的行可以保留。人工审阅提交内容时，核对 compare 链接以及用户可见变更的范围与措辞。
- 发布提交只包含白名单路径。发布准备、版本标签、CI 构建和线上资产核对步骤见 [maintenance/RELEASE.md](maintenance/RELEASE.md)。

## 6. 验证与验收

### 6.1 测试层与 GUI 手验

| 失败模式                             | 最低证据                      |
| ------------------------------------ | ----------------------------- |
| 纯逻辑、解析、选择、校验             | Node 测试（`tests-node/`）    |
| Gecko 沙箱、宿主 API、realm/生命周期 | Zotero 进程内测试（`test/`）  |
| 原生窗口、焦点、剪贴板、菜单、迁移   | 本地 GUI 验收或明确的手动记录 |
| 架构边界、共享状态                   | 运行时断言和契约文档映射      |

- 修复 bug 先补能复现的回归测试。不能自动化的宿主交互写入 GUI 验收步骤。
- 测试数量与风险相称。核心纯函数多测，纯装配代码可以用运行时或验收覆盖。
- 每项验证记录命令、结果和剩余盲区。“应该没问题”不能代替证据。
- 公共契约和验证映射更新到 [HOST_OBLIGATIONS.md](HOST_OBLIGATIONS.md) 或对应测试规范。
- 涉及原生窗口显示、条目树焦点、UI 密度切换或重开状态时，GUI 手验至少四步：打开窗口并确认可见，在条目树中移动焦点并确认落点，切换一次 UI 密度并确认窗口跟随，关闭并重开窗口确认状态正确且无残留。结果记录在 issue、PR 或验收记录中。

### 6.2 逐提交五门

对每个提交分别运行以下五项检查。

- `npx tsc --noEmit`
- `pnpm lint:check`
- `pnpm test:node`
- `pnpm build`
- `pnpm test --no-watch`（真实 Zotero 运行时）

不得只验证最终 tip。历史重写后逐提交重跑五门并记录每个提交结果。完整范围验证、预检模式限制、退出状态和钩子行为见 [maintenance/GIT.md](maintenance/GIT.md)。

本地普通提交由 `pre-commit` 执行五门，任一步失败即阻止提交。钩子可通过 `--no-verify` 或 `BANYAN_WIP=1` 绕过，WIP 提交不得进入共享历史。CI 只检查新增提交集的消息与历史，代码检查仅针对当前 checkout，不能证明每个 SHA。

### 6.3 历史重写验收

- 纯重排时最终树与原备份的差异必须为空。若同批合入经授权的修正，先独立保存目标树，逐项核对它与原备份的差异。最终树必须与目标树完全一致。
- 用 `git range-diff <基线>..<备份分支> <基线>..HEAD` 对照重写前后的提交序列，确认每个提交的内容和归属没有意外变化。最终树 diff 为空只说明结果一致，提交序列仍要通过 range-diff 检查。
- 检查 tag、备份分支、工作区与生成文件状态。
- 中间提交失败时修提交本身，不跳过验证，也不在最终 tip 追加补丁。
- 对重写范围内全部提交运行 `pnpm check:commits --range <base>..<head>`；遗留的消息格式或验证记录债务随重写清理，不把已知失败提交留在重写线里。
- 强推后按 [GIT.md](maintenance/GIT.md#授权强推后的必做验收)逐 release 保留显式 `workflow_dispatch` 绿灯记录；自动 `mode=rewrite` run 只跳过范围检查，不是验收。

### 6.4 前端与发布门禁

- 改动 `integrations/` 或发布前，按 [maintenance/RELEASE.md](maintenance/RELEASE.md) 完成集成产物一致性检查与前端发布门禁。命令和平台要求以该文档为准。
- 集成产物检查要求 `addon/content/integration` 与子模块源码和构建产物逐字节一致，`integration-manifest.json` 与磁盘一致，dotm 的 Ribbon 控件与 `Ribbon.xml` 一致。
- 发布前在对应平台跑通 Word 与 WPS 门禁，并在 Banyan 侧运行完整前端门禁。成功时写入绑定子模块 HEAD、Word/WPS 摘要与锁文件的 `agent/frontend-verification.json`，纳入发布提交。静态运行不生成回执。
- Word 门禁覆盖全项目 VBA 编译、dotm 与 `src/` 及 `Ribbon.xml` 的一致性、全部 VBA 测试套件和 Ribbon 动作覆盖矩阵。WPS 门禁覆盖 lint、类型、构建、发布产物完整性、Ribbon 控件与处理器、图标、文案一致、特性覆盖矩阵和真实 WPS 套件。
- VBA 按需编译，import 或保存成功不足以证明工程可运行。“隐藏模块编译错误”一律视为发布阻塞，必须由全项目编译门禁证明，不能归为测试台限制。发布后核对线上 XPI 与 tag 提交、更新清单哈希及包内前端产物。

## 7. 提交信息

采用“短 subject + 空行 + 分点 body”：

- subject 使用小写 conventional type（如 `fix`、`feat`、`docs`），可带 scope，后接祈使句摘要。不加句号，硬上限 72 字符，建议不超过 50 字符。
- subject 与 body 之间空一行。body 用 `- ` 分点说明 what 和 why，每行不超过 72 字符，续行缩进 2 个空格。
- 改动 `src/**` 或 `addon/**` 的提交在 body 末尾附验证小节。标题写 `Verification`，不要以 `#` 开头，Git 的注释清理会删除 `#` 开头的行。每条证据以 `- ` 开头，无法验证时写 `Verification: n/a -- <原因>`。旧的 `## Verification` 仍可读。
- 一个提交只表达一个意图，不混入格式化、重构和行为变化。

示例（只示意格式，不代表其中的验证已执行）：

```text
fix(styles): keep executable style state in the owning window

- Cache style instances in each window bundle and keep the shared index
  serializable as files plus a monotonic epoch.
- Move executable declarations into a main-window-only module. Dialogs
  request index reloads and field checks through `addon.api`.

Verification
- <实际执行的验证命令与结果>
```

## 8. 文档与经验固化

- 新特性按 [§2](#新特性记录) 留档。反复出现、难以定位或涉及架构取舍的问题，写入复盘或决策记录。记录根因链、触发因素、考虑过的方案、最终决策、剩余风险、验证证据、行动项和相关提交。复盘使用 [templates/INCIDENT-REVIEW.md](templates/INCIDENT-REVIEW.md)，模板给出最低字段要求，可按问题补充。本地案例放本地工作区，需要共享的放 `docs/`。
- 宿主契约变化同步到 [HOST_OBLIGATIONS.md](HOST_OBLIGATIONS.md)。代码规范同步到 [CODING_CONVENTIONS.md](CODING_CONVENTIONS.md)。工作流和 Git 操作细节写入 [maintenance/GIT.md](maintenance/GIT.md)，发布和前端门禁细节写入 [maintenance/RELEASE.md](maintenance/RELEASE.md)，提交信息规范留在本文。
- 定期合并重复和过期文档，保持单一事实源。删除文档前检查引用并改链。
- 公开维护的文档不得引用不随仓库提交的本地路径或目录名。本地验收步骤、调研和案例只在本地工作区维护。
- `AGENTS.md` 按任务索引维护。它的定位、增删、审计和证据边界见 [AGENTS_MAINTENANCE.md](AGENTS_MAINTENANCE.md)，本文不重复相关理论。

## 9. 协作与报告

- 大范围历史重写、跨层重构、公共接口变化或不可逆操作，先给方案、备选和取舍，再按 §4.2 或 §5 取得用户明确确认。确认请求同时说明做什么和为什么。
- 文档和规范类修改先给提纲或草案供审阅，再写入仓库。
- 执行中出现失败、回滚或与预期不符的结果，如实报告，不藏在最终总结里。
- 验收声明只依据实际执行并记录过的证据。未执行的检查不写成已通过。

## 10. Definition of Done

交付前逐项核对。前端、发布和 GUI 检查按任务涉及的范围执行。

- [ ] 根因和归属层已确认，修复位于最早的正确提交，同类问题没有带入后续提交。
- [ ] 新特性从引入起使用当前架构，没有先旧后新的过渡状态。
- [ ] 新特性已按 [§2 的要求](#新特性记录) 留档并通过 `pnpm check:feature FEATURE_NAME`，调研、取舍与验收证据已核对。相关待办已按触发条件复查。
- [ ] 修复、重构、特性和启用性工作的顺序符合 §3.3，基础提交与业务代码执行相同门禁。
- [ ] 相关测试已补，失败模式对应的测试层已覆盖。宿主交互有 GUI 验收记录或明确说明。
- [ ] 涉及原生窗口、焦点、UI 密度切换或重开状态时，已按 §6.1 完成 GUI 手验并记录结果。
- [ ] 每个提交独立通过 §6.2 的五门。历史重写按 §6.3 完成逐提交验证、最终树 diff 和 range-diff。WIP 提交未进入共享历史。
- [ ] 授权强推已合并为一次推送，重写范围 `check:commits` 全通过，每个重写后的 release 都有显式 `workflow_dispatch` 绿灯记录；未把 `mode=rewrite` 的自动 run 当作验收。
- [ ] 前端子模块改动或发布时，按 §6.4 与[发布流程](maintenance/RELEASE.md)跑过完整前端门禁。发布时将 `agent/frontend-verification.json` 回执纳入发布提交。
- [ ] 涉及集成产物时 `pnpm verify:integrations` 通过，发布后已核对线上 XPI、更新清单与包内前端产物。
- [ ] 发布相关改动已通过 `pnpm check:release --preflight`。发布提交符合 §5，只含白名单路径，子模块 pin、回执和 CHANGELOG 覆盖已核对，发布检查通过。
- [ ] 工作区干净，`pnpm check:hooks` 显示五个 Git 钩子已安装。历史重写时最终树与已核对的目标树一致，tag 和已发布历史未动。
- [ ] 提交信息符合 §7。
- [ ] 顽固问题已按 §8 记录，契约文档和过时文档已同步。
- [ ] 大改动已获用户确认，失败、回滚和剩余风险已如实记录。

## 11. 参考依据

这些来源支持拆分提交、增量迁移、逐提交可构建、range-diff 校验和复盘记录。具体规则以本仓库约束为准。

工作流与提交拆分：

- Kent Beck 的 preparatory refactoring：
  <https://martinfowler.com/articles/preparatory-refactoring-example.html>
- Google 对小 CL 的拆分建议：
  <https://google.github.io/eng-practices/review/developer/small-cls.html>
- Linux 内核的“每个逻辑变更一个 patch、每个 patch 后可构建”：
  <https://docs.kernel.org/process/submitting-patches.html#separate-your-changes>
- FreeBSD 发布工程的稳定化阶段：
  <https://docs.freebsd.org/en/books/dev-model/#process-release-engineering>
- Branch by Abstraction：
  <https://martinfowler.com/bliki/BranchByAbstraction.html>
- Strangler Fig Application：
  <https://martinfowler.com/bliki/StranglerFigApplication.html>

历史重写：

- git range-diff：<https://git-scm.com/docs/git-range-diff>

提交信息：

- Chris Beams, _How to Write a Git Commit Message_：<https://cbea.ms/git-commit/>
- Conventional Commits：<https://www.conventionalcommits.org/en/v1.0.0/>

复盘与决策模板：

- 公开来源见 [templates/INCIDENT-REVIEW.md](templates/INCIDENT-REVIEW.md) 的“参考编排”。
