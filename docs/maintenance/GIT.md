# Git 钩子与提交验收

> 提交信息格式见 [开发原则 §7](../DEVELOPMENT_PRINCIPLES.md#7-提交信息)，完成标准见
> [§10 Definition of Done](../DEVELOPMENT_PRINCIPLES.md#10-definition-of-done)。环境、代码
> 归属和测试分层见 [贡献指南](../CONTRIBUTING.md)。本手册说明仓库脚本实际执行的钩子、
> 推送和逐 SHA 验收流程。

## 安装与检查

仓库在 `.githooks/` 维护五个钩子，入口如下：

| 钩子           | 脚本入口                                              | 作用                             |
| -------------- | ----------------------------------------------------- | -------------------------------- |
| `pre-commit`   | `scripts/runPreCommit.mjs`                            | 前置检查、暂存树五门、WIP 标记   |
| `commit-msg`   | `scripts/checkCommitMessage.mjs --file "$1" --staged` | 校验提交信息和暂存路径           |
| `pre-push`     | `scripts/runPrePush.mjs "$1" "$2"`                    | 拦截新增 WIP、校验授权与发布标签 |
| `post-commit`  | `scripts/auditHooks.mjs post-commit`                  | 追加提交审计                     |
| `post-rewrite` | `scripts/auditHooks.mjs post-rewrite`                 | 追加重写审计                     |

`pnpm install` 通过 `prepare` 运行 `scripts/installGitHooks.mjs`，设置 `CI` 环境变量时跳过。
已有工作区可运行 `pnpm run prepare`。安装脚本按 `git rev-parse --git-path hooks/<name>` 定位
实际钩子文件，从 `.githooks/` 复制内容。已有同名钩子且内容不同时保留原文件，提示手工合并。
`core.hooksPath` 指向仓库 `.githooks` 时补可执行位，指向其他目录时不代改，需要手工接入。
合并 `pre-push` 时保留 Git 经标准输入传入的引用列表。

`pnpm check:hooks` 按实际钩子文件内容与 `.githooks/` 比对，并检查 `.githooks/` 中的
`banyan-hook:*` 标记。标准钩子路径下缺失或内容不一致会返回非零。自定义外部
`core.hooksPath` 下，无法确认调用链的钩子会显示 `chain unknown`，内容完全一致的钩子标为
已安装，仍建议人工确认。脚本通过 `git rev-parse` 定位路径，支持 linked worktree。

`pre-commit` 的前置检查要求 Node.js 24 及以上、pnpm 10.24.0、已安装 `node_modules`，以及
环境变量或 `.env` 中配置的 `ZOTERO_PLUGIN_ZOTERO_BIN_PATH`。缺少任一项时退出 1。

## 日常提交

普通提交使用当前 checkout 的默认 `index`。使用 `git commit --all` 或 `git commit -am` 时，
Git 会把已跟踪改动写入 `index.lock`，钩子同样接受。`pre-commit` 只接受这两个索引路径，其他
`GIT_INDEX_FILE` 会被拒绝。指定路径提交或只暂存部分改动时，普通提交会被拒绝。

钩子要求已跟踪工作树与索引一致，且不存在未忽略的未跟踪文件。任一条件不满足时，提交在运行
门禁前退出 1。`git commit --all` 只纳入已跟踪文件的改动，不处理未跟踪文件。

输入检查通过后，依次运行五道门禁：

- `npx tsc --noEmit`
- `pnpm lint:check`
- `pnpm test:node`
- `pnpm build`
- `pnpm test --no-watch`

门禁针对工作树运行。结束后会复核暂存树、HEAD、未暂存改动和未跟踪文件。任一命令失败或输入
发生变化时退出 1，不写入已验证标记。成功后写入当前 checkout 的
`gitDir/banyan/markers/<tree>.json`，`post-commit` 将结果写入共享
`commonDir/banyan/audit.log` 并清除待用标记。

`commit-msg` 运行 `check:commit-msg`，校验本次提交信息和暂存路径，失败会阻止提交。

### WIP

仓库提供的本地 WIP 入口是 `BANYAN_WIP=1 git commit`。它仍会执行 Node.js、pnpm、
`node_modules` 和 Zotero 路径的前置检查，随后跳过暂存一致性与五道门禁，写入当前 checkout 的
WIP 树标记。`post-commit` 把该树绑定到提交 SHA，记录在共享
`commonDir/banyan/wip/commits/<sha>.json`。`pre-push` 检查本次新增历史中的所有提交，发现
WIP 记录则拒绝推送。WIP 提交必须在推送前重写或压缩，不得进入共享历史。

### linked worktree

linked worktree 的 `.git` 文件指向各自的 `gitDir`，多个 worktree 共享 `commonDir`。待用的
已验证标记和 WIP 树标记保存在各自 `gitDir/banyan/`，不同 worktree 的同一暂存树互不影响。
已提交 WIP 记录、审计日志和授权记录保存在共享 `commonDir/banyan/`，按 SHA 或 ref 对所有
worktree 生效。钩子路径由 `git rev-parse --git-path` 解析，不要假设它位于
`<checkout>/.git/hooks`。

### 证据边界

- 已验证标记按 tree 保存，不绑定 commit SHA。审计条目的 `evidenceScope` 为 `tree`，仅覆盖
  该 tree 的内容，不含钩子调用链信息。
- `git commit --no-verify` 跳过 `pre-commit` 与 `commit-msg`，不运行五道门禁。`post-commit`
  找不到匹配标记时记录 `precommit: false`。审计写入失败也不会阻止提交，两个 post 钩子都以
  `|| true` 调用。
- 审计日志是本地普通文件，可被修改或删除，不能作为不可伪造的验证回执。

## 推送

`pre-push` 从标准输入读取 Git 传入的引用列表，参数为远端名和 URL。新建引用时不做远端查询。
更新或删除已有远端引用前运行 `git ls-remote --refs`，远端不可读取时退出 1
（`PREPUSH-INCONCLUSIVE`）。

钩子执行以下检查：

- 拒绝本次新增历史中的 WIP 提交。新分支或新标签检查从本地提交可达的全部祖先，已有远端引用
  只检查远端基线之后新增的部分。任一提交存在共享 WIP 记录即失败，记录损坏或树不一致同样
  失败。
- 破坏性更新需要近期授权记录：远端分支非快进对应 `force-push`，更新远端已有标签对应
  `tag-move`，删除远端引用对应 `delete-refs`。新建引用和分支快进不需要授权记录。记录缺失、
  过期或与 ref 不匹配时退出 1。
- 推送 `v*` 标签时，标签名必须等于 `v${package.json version}`，随后运行 `pnpm test:release`。
  标签名不符或测试失败都会阻止推送。
- 授权重发历史版本时，旧 `v0.6.0-beta.1..3` 等标签名不等于当前 `package.json` 版本，正常
  pre-push 会按上一条拒绝。仅在用户明确临时授权覆盖旧 Release、并分别记录 `force-push`、
  `tag-move`、`delete-refs` 后，才可用带旧对象 `--force-with-lease` 的 `--no-verify` 推送这些
  历史标签；必须保留授权记录与 lease 证据。当前版本的新标签、发布提交和普通分支仍须走正常
  钩子，不能用该例外绕过 `test:release` 或五门。

所有推送都需用户明确授权。钩子只对部分操作核对记录。
取得授权后，用以下命令把记录写入共享 Git 目录，默认有效 10 分钟，可用 `--expires <n>m|h|d` 调整：

```shell
pnpm authorize --action <action> --refs <ref-glob> --reason "<原因>" --user-quote "<用户原话>"
```

执行强制推送、移动远端标签或删除远端引用前，必须先向用户说明将改变的 ref 和原因，取得明确
授权。`pnpm authorize` 只用于本地审计和推送前校验，无法验证用户是否同意，也不能替用户作
决定。不得在没有明确授权时生成记录或编造 `--user-quote`。授权记录不改变远端，也无法阻止
`git push --no-verify`、`git tag -f`、`gh` 或网页操作。

## CI 与逐 SHA 验收

### CI 范围

`ci.yml` 通过 `scripts/ciCommitRange.mjs` 计算提交范围：

- 普通 `push` 使用 `before..after`，要求 `before` 非零且是 `after` 的祖先；非祖先、不可验证或
  未知的 push 仍直接失败，不要靠修改事件或跳过检查绕过。
- **授权强推/历史重写**（push payload 的 `forced: true`）返回 `mode=rewrite`：自动 push run
  跳过 `check:commits` 与 `check:history --mode release-line`，在 job notice 和
  `$GITHUB_STEP_SUMMARY` 中写明“需要显式 rewrite 验收”。同一 run 的构建、集成、lint 和测试
  仍针对当前 checkout 执行；这些绿灯只说明当前树能构建/测试，**不是重写范围验收**。
- 新分支的零 `before` 仍 fail-closed，需要以 `workflow_dispatch` 显式提供单个 base SHA。
- `pull_request` 使用 `base.sha..head.sha`；`workflow_dispatch` 使用显式输入的 base SHA 与 ref
  的 head 组成 `base..head`；也可用可选的 `head` 输入指定一个精确的历史提交作为 head，用于
  验收内置 workflow 尚不支持 `workflow_dispatch` 的旧 tag。

CI 在非 `rewrite` 的范围内运行 `check:commits` 和 `check:history --mode release-line`，检查
提交信息与发布线历史。构建、lint 和测试针对当前 checkout，不能单独证明范围内每个 SHA 都
通过门禁。`release.yml` 在 `v**` 标签上构建并测试当前标签。

### 授权强推后的必做验收

强推后的自动 push run 跳过范围检查只是降噪，不是验收。必须为每个被重写的发布提交保留一条
**显式 `workflow_dispatch` 绿灯**：

```shell
gh workflow run ci.yml --ref <release-tag> -f base=<previous-release-commit-sha>
```

- `--ref` 优先指向被验收的发布 tag；`base` 取该范围的前一个发布提交。`check:history --mode
release-line` 一个范围只接受一个 release commit（多个会报 `HI-3`），所以发布线要逐个
  release 分派，不能用一条多 release 范围或较窄范围的绿灯代替整条重写线。
- 若某个历史 tag 里的 `ci.yml` 还没有 `workflow_dispatch` 触发器（旧 tag 的 workflow 是固定
  历史，不能改 tag 补步骤），GitHub 对 `--ref <tag>` 会返回 HTTP 422。此时从当前分支（其
  `ci.yml` 支持精确 `head` 输入）分派同一发布范围：

  ```shell
  gh workflow run ci.yml --ref 0.6.0-beta -f base=<previous-release-commit-sha> -f head=<release-commit-sha>
  ```

  `head` 必须是该 release 的提交 SHA；不得省略 `head`（否则会拿分支 tip 代替历史 head 并把
  多个 release 混进同一范围），也不得用较宽/较窄范围冒充该 release 的验收。

- 例如重写后的 beta 线依次对每个 `v0.6.0-beta.N` 分派：beta1 的 `base` 取 `v0.5.0` 对应
  提交，beta2 取 beta1 提交，依此类推；beta1–beta3 可能需要上述 `head` 回退，记录每个绿灯的
  run ID 与使用的 ref/base/head。
- 重写前把所有要改的历史一次整理好再推，不要连续多轮强推；确需多轮时每轮重新分派并记录。
  自动 `mode=rewrite` 的绿灯、跳过检查或缩小 `base` 口径都不能写成验收通过。
- `workflow_dispatch` 绿灯只证明该范围检查通过，不代替强推前按[推送](#推送)取得的授权记录。

### 逐 SHA 验收

重写前按[开发原则 §4.2](../DEVELOPMENT_PRINCIPLES.md#42-历史边界)取得授权，保留原分支备份。
记录两段历史的共同基线、旧分支和预期最终树。重写后对新提交逐一执行完整验收。

```shell
pnpm verify:commit-range --range <base>..<head> --full
```

省略 `--full` 或传入 `--fast` 时运行快速预检。`--range` 必须是单个 `base..head`，不接受
`...` 或额外 `..`。

完整逐提交验收耗时可能超过单次工作会话；没有生成新的完整回执时，不得声称已完成 §6.3 的
逐提交验收，必须在交付报告中明确列出未执行的 range 与已完成的替代检查。

`--fast` 是默认预检模式，不要求显式接受或 Zotero 路径。它在临时 worktree 中逐个 checkout
提交，缺少集成产物时尝试从主工作树复制并记录 `assets.verified: false`。随后依次运行
`pnpm check:generated`、`npx tsc --noEmit`、`pnpm lint:main`、`pnpm typecheck:tests` 和
`pnpm test:node`。它不重建子模块前端，也不覆盖完整五门，不能替代逐提交验收。

`--full` 要求显式设置 `BANYAN_VERIFY_FULL_ACCEPT=1`，并在环境中导出指向真实 Zotero 的
`ZOTERO_PLUGIN_ZOTERO_BIN_PATH`，不读取 `.env`。验收在独立的 detached worktree 中运行，
逐个 checkout 范围内的 SHA，按该提交的 gitlink 更新并清理子模块，依赖哈希变化时运行
`pnpm install --frozen-lockfile --prefer-offline`，然后运行 `pnpm integrations:build` 和
`pnpm verify:integrations`，复核子模块 pin 与集成产物，再按 `tsc --noEmit`、`lint:check`、
`test:node`、`build`、`test --no-watch` 的顺序运行五门。任一提交失败即停止。

两种模式默认在 `.scaffold/verify-range/` 下创建唯一临时目录，完整模式还会创建独立 profile。
显式 `--worktree` 与完整模式的 `--profile` 必须是尚不存在且互不相同的路径。命令只向子进程
传递白名单环境变量，不复制 `.env`，`pnpm install` 单独获得 `CI=1` 以避免 `prepare` 写入
共享钩子。

### 复核重写结果

把 `<base>` 换成共同基线，`<backup>` 换成原分支备份。纯重排直接用备份作为
`<expected-tree>`。若同时合入已审阅的修正，先单独保存并核对这些差异，再用含修正的目标树比较。

```shell
git diff --exit-code <expected-tree> HEAD --
git range-diff <base>..<backup> <base>..HEAD
pnpm check:commits --range <base>..HEAD
pnpm check:history --mode release-line --range <base>..HEAD
```

逐项核对拆分、合并、删除和新增的原因，再检查标签、子模块、工作区与回执覆盖的 SHA。

### 保留与退出码

验收回执保存在 `.scaffold/receipts/` 下，文件以独占创建打开，已有文件不会被覆盖。
回执记录解析后的 base/head、预期提交集、每个提交的实际 SHA、步骤结果、依赖与资产摘要、清理
结果和退出码。

默认结束时先校验所有权标记和真实路径，再清理临时 worktree 与 profile。`--keep` 跳过清理，
保留创建的临时目录，完整模式包括 worktree 与 profile，路径记录在回执中。清理失败或目录
所有权异常时保留现场并报告，原本成功的结果改为退出码 3。

| 退出码 | 含义                                                                                                                                                                                                    |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0      | 范围内所有提交通过所选门禁，清理成功。使用 `--keep` 时跳过清理。                                                                                                                                        |
| 1      | 门禁失败、跟踪文件或 HEAD 漂移、子模块 pin 不符、构建后资产缺失。                                                                                                                                       |
| 2      | 参数或范围错误，包括空范围、无效的 `--range` 或无法解析提交。                                                                                                                                           |
| 3      | 无法判定：缺少完整模式前提、超过 `--max-commits`（默认 50）或 `--budget-minutes`（默认 60）、目录冲突或创建失败、checkout 与子模块异常、所有权、清理或回执失败。退出码 3 按未通过处理，排除条件后重跑。 |
