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

- `push` 事件使用 `before..after`，要求 `before` 非零且是 `after` 的祖先。新分支的零 `before`
  会让 CI 失败，需要以 `workflow_dispatch` 显式提供单个 base SHA。
- `pull_request` 事件使用 `base.sha..head.sha`。
- `workflow_dispatch` 使用显式输入的 base SHA 与 head 组成 `base..head`。

CI 在范围内运行 `check:commits` 和 `check:history --mode release-line`，检查提交信息与发布线
历史。构建、lint 和测试针对当前 checkout，不能单独证明范围内每个 SHA 都通过门禁。
`release.yml` 在 `v**` 标签上构建并测试当前标签。
