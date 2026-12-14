# Banyan 发布流程

> 发布作业覆盖本地发布机与 GitHub Actions。工作原则、历史边界和提交规范见
> [开发原则与工作流](../DEVELOPMENT_PRINCIPLES.md)，推送钩子与历史验收见
> [GIT.md](GIT.md)。

Banyan 与 Word、WPS 两个前端子模块绑定发布。两个子模块以 gitlink 锁定提交，
`addon/content/integration/` 中的产物由锁定提交在本地和 CI 中实时构建，永不提交。
流程分为本地准备与 CI 发布两段：本地完成准备、前端验收、升版、提交和打标签，
推送 `v*` 标签后由 CI 从锁定 pin 重建、测试并发布同一个生产 XPI。

## 1. 发布机与前置

- Windows 发布机，安装 Word 与 WPS。`pnpm verify:frontends --full` 在非 Windows
  平台直接失败，Word 全项目编译需要 Word，WPS `--live` 需要真实 WPS 宿主。
- Node.js 24 及以上，pnpm 10.24.0，已安装依赖，五个 Git 钩子已安装。可用
  `pnpm check:hooks` 核对钩子状态。
- 在环境变量或 `.env` 中配置 `ZOTERO_PLUGIN_ZOTERO_BIN_PATH` 指向 Zotero beta
  可执行文件。提交钩子与生产测试都读取它，运行期间避免启动其他 Zotero 实例或更新。
- 工作区干净，子模块已初始化。开始前审阅清楚将要进入发布提交的改动和将要推送的范围。

## 2. 本地准备与前端验收

```shell
pnpm release:prepare
```

该脚本依次执行以下步骤：

1. `pnpm check:release --preflight` 检查改动位于 `preflightAllowed` 集合内，
   并且没有未跟踪文件。
2. `pnpm update` 更新依赖范围并刷新 `pnpm-lock.yaml`。
3. `pnpm submodules:update` 初始化子模块并推进到远端默认分支，更新父仓库 gitlink。
4. `pnpm integrations:build` 与 `pnpm verify:integrations` 重新装配并核对集成产物。
5. `pnpm verify:frontends --full` 运行前端完整发布门禁并写入回执。
6. `pnpm build` 构建当前版本并执行类型检查。
7. `pnpm changelog` 生成或更新 `CHANGELOG.md` 条目。

### 前端门禁

`pnpm verify:frontends --full` 要求 Windows、Word 和真实 WPS 宿主，拒绝
`ALLOW_SKIP_WORD_GATE=1` 与 `SKIP_WPS_LIVE=1`。它先运行一次
`verify:integrations`，再依次运行两个子模块自己的发布门禁，最后再运行一次
`verify:integrations`。门禁前后会比对子模块 HEAD 与父仓库 gitlink、`Banyan.dotm`
摘要、WPS 产物摘要以及 `pnpm-lock.yaml` 和
`integrations/Banyan-for-WPS/package-lock.json` 两个锁文件，任何变化都会拒绝写入
回执。两项门禁都通过后才写入 `agent/frontend-verification.json`。

- **Word**：在 `integrations/Banyan-for-Word-VBA` 执行
  `powershell -ExecutionPolicy Bypass -File test/Verify-Release.ps1`。覆盖全项目 VBA
  编译（Debug → Compile）、提交的 `Banyan.dotm` 与 `src/` 及 `Ribbon.xml` 一致性、
  全部 VBA 测试套件、Ribbon 动作覆盖矩阵。VBA 按需编译，导入或保存成功不代表工程
  可运行。隐藏模块编译错误一律视为发布阻塞，必须由全项目编译门禁证明，不能归为
  测试台限制。
- **WPS**：在 `integrations/Banyan-for-WPS` 执行
  `npm run verify:release -- --live`。覆盖 lint、类型检查、构建、发布产物完整性
  （含 `ui/*.html` 等生产入口页）、Ribbon 控件与处理器/图标/文案一致、特性覆盖矩阵，
  `--live` 追加真实 WPS 套件。`SKIP_WPS_LIVE=1` 只运行静态部分，不能用于发布验收。
- **离线加载项与干净 profile**：WPS `--live` 由 dev 页面驱动，不能替代「干净 Zotero
  profile（`serverTrustedOrigins` 为空）+ 已安装离线加载项 + 真实点击」的验证。发布前
  需在干净 Zotero profile 中按最终鉴权契约检查离线加载项的认证请求，并在 Windows 发布机
  人工复核真实 WPS 离线页面，记录请求头、状态与 `serverTrustedOrigins` 状态。
  `pnpm verify:wps-auth`（`scripts/verifyWpsOfflineAuth.mjs`）用临时干净 profile 启动
  生产 XPI（不安装/不启动 WPS），由 Node 按离线页面的请求头（`Origin: file://`、
  精确 `X-Banyan-Client: Banyan for WPS`、公共头）向认证路由发真实 HTTP 请求，断言
  正向 200、`Origin: null`/其它 opaque Origin/伪造客户端名 403、CORS 预检、20 MiB
  body limit、无 Origin 原生 Word/WPS 请求仍放行，且临时 profile 的 startup sync 为
  `skipped-absent`、真实 WPS/Word 目录未被修改；CI 的 `build` job 与 release 工作流在
  `Test production XPI` 后运行它（需要已构建 XPI 与 Zotero beta），覆盖服务端与 HTTP
  层。真实 WPS 离线页面仍需在发布机人工复核。

### 集成产物、pin 与回执

- `pnpm integrations:build` 在 WPS 子模块执行 `npm ci` 后构建，选取最新
  `<Name>_<Version>` 产物同步到 `addon/content/integration/WPS/`，复制 Word 子模块
  已提交的 `Banyan.dotm` 到 `addon/content/integration/Word/`，再生成 WPS
  `addin-manifest.json` 与 `integration-manifest.json`。子模块缺少
  `package-lock.json` 时退回 `npm install`，发布前应保证锁文件已提交。
- `pnpm verify:integrations` 校验 `addon/content/integration/` 与子模块源码及构建
  结果逐字节一致、`integration-manifest.json` 与磁盘文件及摘要一致、WPS 入口页齐全、
  dotm 的 Ribbon 控件与 `Ribbon.xml` 及处理器一致、`pluginVersion` 与 `package.json`
  一致。
- `addon/content/integration/` 被 `.gitignore` 忽略，永不提交。CI 按锁定的子模块
  提交重新构建。两个 `integrations/` 子模块是已跟踪的 gitlink，指向新提交时会出现在
  `git status` 中，按普通改动审阅即可，不需要 `git add -f`。
- `agent/frontend-verification.json` 绑定 schema 与 gate 版本、`mode: full`、
  `gates.word/wps: live`、UTC 时间戳、两个子模块的 HEAD 与 gitlink、`Banyan.dotm`
  摘要与大小、WPS 产物摘要与文件数/字节数、两个锁文件的 SHA-256。回执只是验证记录，
  不构成推送或发布授权。静态运行或跳过开关不会写入回执。

### 发布白名单与首次暂存

`agent/release-whitelist.json` 区分两组路径：

- `pnpm check:release --preflight` 使用 `preflightAllowed`，允许发布候选改动、
  构建生成物（如 `typings/i10n.d.ts`、样式编辑器生成文件、AI 工作区类型）和
  `agent/frontend-verification.json` 留在工作区，集合外改动或任何未跟踪文件都会失败。
- `pnpm check:release --preflight --strict` 使用 `releaseCommit`，只允许
  `package.json`、`pnpm-lock.yaml`、`CHANGELOG.md`、`toolchain.lock.json`、
  `.gitmodules`、`integrations/Banyan-for-WPS`、`integrations/Banyan-for-Word-VBA`、
  `agent/frontend-verification.json`。其他已修改文件或任何未跟踪文件都会阻止发布。
  `--strict` 只能与 `--preflight` 同用。

`pnpm verify:frontends --full` 只写回执，不暂存文件。首次生成
`agent/frontend-verification.json` 时它是未跟踪文件，严格预检会因此失败，运行
`pnpm release` 前先执行 `git add agent/frontend-verification.json`，并清理其他未跟踪
文件。若严格预检报告允许集合外的文件发生变化，先在工作区处理这些变化，不要放宽
白名单。

## 3. 审阅、CHANGELOG 与离线验证

`pnpm release:prepare` 完成后人工检查：

- `CHANGELOG.md` 的完整性、准确性和有效性。
- 子模块 pin、Word dotm 与 WPS 产物是否来自已通过门禁的提交。
- `pnpm-lock.yaml` 与 `agent/frontend-verification.json` 的变化及绑定值。
- `git status` 中没有允许集合外的生成物或未跟踪文件。

### CHANGELOG 人工改写

只有发布提交可以修改 `CHANGELOG.md`。`check:history` 拒绝非
`chore(publish): release ...` 提交改动它、同一范围出现多个发布提交或出现
fixup!/squash! 提交。`pnpm changelog` 按上一个 `v*` 标签以来的约定式提交生成条目。

人工合并或改写条目时，在条目结尾用来源键引用其覆盖的用户可见提交：

```markdown
- 合并后的条目说明 <!-- commits: 完整40位SHA 完整40位SHA -->
```

将占位符替换为确切的 40 位十六进制提交哈希。每个用户可见提交在本次发布中只引用
一次，引用必须指向本次发布范围内可见类型的提交（`ci`、`style`、`chore` 不在可见
类型中），不能使用短 SHA、范围外提交或未知提交。自动生成且章节、scope、描述对应的
普通条目可以保留。人工章节可使用 `Submodules` 与 `Compatibility`。
`check:release` 校验标记格式、覆盖完整性、重复引用和隐藏类型引用。

人工还要核对：

- 本版本所有用户可见变更都有条目，描述与最终代码和行为一致。
- `CHANGELOG.md` 的 compare 链接（`compare/v<上一版本>...v<本版本>`）以及其中的
  提交、issue 链接在标签发布后可以解析。`check:release` 不联网检查链接。
- 措辞和范围不包含未实现、已改动或过时的说法。

### 离线验证

发布提交生成后可在不依赖工作区与网络的条件下复核：

```shell
pnpm check:release --commit <sha> [--prev-tag <tag>]
```

该模式只读取 git 对象中的 `package.json`、`CHANGELOG.md`、配置和提交树，不读取
工作区、`node_modules` 或 registry，也不检查依赖与子模块。检查使用当前 HEAD 的规则文件。它不能与 `--deps` 同用，
`--deps` 只能配合 `--tag` 使用。检查内容包括发布提交主题
`chore(publish): release v<版本>`、发布提交路径白名单、CHANGELOG 覆盖与配置哈希。
退出码 0 为通过，1 为违规，2 为参数错误，3 为不判定。退出码 3 不算通过，例如
`changelog.config.mjs` 变化后未同步 `agent/changelog-types.json` 的配置哈希，或契约
不可判定。

## 4. 授权、升版与提交

本地 `pnpm release` 调用 `zotero-plugin release`，会升版、提交、打标签并直接推送。
`zotero-plugin.config.ts` 配置 `bumpp.release = "prompt"`、`bumpp.all = true`，本地
`bumpp.execute = "pnpm release:postbump"`。执行前必须核对并取得用户明确授权，说明
将推送的提交范围、新标签、本地其他标签和发布资产。验证回执与门禁通过只是证据，
不构成推送或发布授权。

`bumpp.all = true` 使 bumpp 12.3.0 依次执行 `git add --all`、
`git commit --allow-empty --all`、`git tag`、`git push`、`git push --tags`。
`git add --all` 会把未跟踪但未被忽略的文件加入提交，`git push --tags` 会推送本地
全部标签，包括与本次发布无关的旧标签。运行前先用 `git tag --list` 核对本地全部
标签，并确认没有多余未跟踪文件。

执行步骤：

1. 在交互提示中选择版本，bumpp 更新 `package.json`。
2. `pnpm release:postbump` 依次执行 `pnpm integrations:build`、
   `pnpm verify:integrations`、`node scripts/frontendReceipt.mjs --verify --pending`、
   `pnpm build`、`pnpm check:release --preflight --strict`。
3. `--pending` 只用于这个本地升版后、发布提交尚未产生的阶段。此时 HEAD 中的父仓库
   gitlink 仍指向旧提交，子模块工作区位于已验证 HEAD 且干净，回执校验因此接受记录
   的 pending gitlink。普通 `--verify` 与 CI 都不接受 pending 指针，发布提交中的父仓库
   gitlink 必须等于回执记录的验证 HEAD。
4. 严格预检通过后，bumpp 提交发布提交、打 `v<版本>` 标签并推送。发布提交主题必须为
   `chore(publish): release v<版本>`。

本地钩子在发布过程中照常生效。`pre-commit` 依次运行 `tsc`、`lint:check`、
`test:node`、`build`、`test --no-watch`，要求工作区与索引一致且没有未忽略的未跟踪
文件。`pre-push` 拒绝本次新增历史中的 WIP 提交，对标签移动、删除、非快进推送要求
存在未过期的 `pnpm authorize` 审计记录，并在推送 `v*` 标签时运行 `pnpm test:release`
（重建、生产 XPI 启动测试与 `verify:prod`）。本地授权记录供事后核对，不能替代
用户授权，也不能阻止 `--no-verify` 或通过 GitHub 界面操作。

## 5. CI 验证与发布

推送 `v*` 标签触发 `.github/workflows/release.yml`，运行环境为 `ubuntu-24.04` 与
Node.js 24。步骤按顺序如下：

1. 检出代码（`fetch-depth: 0`、`submodules: recursive`），执行
   `pnpm install --frozen-lockfile`。
2. `pnpm integrations:build` 与 `pnpm verify:integrations` 从锁定子模块提交装配并
   核对产物。
3. `pnpm check:release --tag "$GITHUB_REF_NAME" --deps --submodules` 与
   `node scripts/frontendReceipt.mjs --verify`。`--tag` 校验附注标签指向当前 HEAD 的发布提交、
   `v<版本>` 与 `package.json` 一致、提交主题与发布路径白名单、CHANGELOG 覆盖及配置
   哈希。`--deps` 校验 pnpm 10.24.0、依赖输入文件与发布提交一致，并运行
   `pnpm outdated` 检查 `current == wanted`，`latest` 超出范围只作提示，该检查访问
   registry，无法判定时退出码 3。`--submodules` 校验 gitlink 等于干净子模块 HEAD、
   远端可达并运行 `verify:integrations`。回执校验拒绝 `--pending`，核对子模块 HEAD、
   Word/WPS 摘要与锁文件。
4. `pnpm verify:frontends` 带 `ALLOW_SKIP_WORD_GATE=1` 与 `SKIP_WPS_LIVE=1`。CI 只
   运行 WPS 静态门禁并跳过 Word 门禁，不写入回执，不能替代本地 Windows Word 全项目
   编译与 WPS `--live`。
5. 安装 Linux 官方 Zotero beta，在 Xvfb 中运行 `pnpm test:dev`
   （`lint:check`、`test:node`、`test --no-watch`），再运行 `pnpm build`、
   `pnpm test:prod` 与 `pnpm verify:wps-auth`（干净临时 profile 的 WPS 离线鉴权真实
   HTTP 探针；CI 的 `build` job 同样执行）。
6. 发布步骤先运行 `pnpm verify:prod`，再通过 `gh api --paginate` 列出全部 GitHub
   Releases。查询失败直接中止，标签已存在时输出拒绝覆盖并失败。随后执行
   `pnpm release`。CI 下 `bumpp.execute = "pnpm verify:prod"`，不升版，
   `release.github.enable = "ci"` 创建 GitHub Release，上传 `banyan.xpi` 与约定式提交
   生成的发布说明，并把 `update.json` 或 `update-beta.json` 上传到 `release` 标签。
   `release:push` 钩子会再次运行生产回执校验。
7. 发布后运行 `node scripts/verifyReleaseAssets.mjs "$GITHUB_REF_NAME"` 下载刚发布的
   XPI 做线上验收。任一步失败时上传 `.scaffold/prod-smoke.log` 为
   `release-production-smoke-log`。

CI 的代码检查只针对当前 checkout，提交信息与历史检查只覆盖本次新增提交范围，不证明
每个历史 SHA 独立通过五门。前端静态门禁与跳过开关只作补充检查。逐提交证明与历史
边界见 [开发原则与工作流](../DEVELOPMENT_PRINCIPLES.md)。

### 授权强推/历史重写后的 CI 验收

强制推送或重写可达历史后，GitHub 自动触发的 push run 会把 `forced: true` 交给
`scripts/ciCommitRange.mjs`，得到 `mode=rewrite`：自动跳过 `check:commits` 与
`check:history --mode release-line`，用 notice 和 job summary 标出“需要显式 rewrite 验收”；
其余构建、集成校验、lint 和测试照常运行。自动 run 的这一跳过不是失败，也**不是验收通过**。

重写验收必须留下显式 `workflow_dispatch` 绿灯记录：

```shell
gh workflow run ci.yml --ref <release-tag> -f base=<previous-release-commit-sha>
```

- `release-line` 模式一个范围只能含一个 release commit；按 release 分别分派，`--ref` 用该
  release 的 tag，`base` 用前一个 release 的提交 SHA。整段多 release 范围会被
  `check:history` 以 `HI-3` 拒绝，不能代替逐 release 验收。
- 历史 tag 内的 `ci.yml` 可能早于 `workflow_dispatch` 支持，直接 `--ref <tag>` 会返回 HTTP
  422；旧 tag 不可改写内容来补 workflow，此时从当前分支分派并显式传入该 release 的提交 SHA：

  ```shell
  gh workflow run ci.yml --ref 0.6.0-beta -f base=<previous-release-commit-sha> -f head=<release-commit-sha>
  ```

  该回退仍只验收 `base..head` 内的一个 release 范围；不得省略 `head`、改用分支 tip 或缩小
  `base` 来制造绿灯。报告须记录每次分派使用的 ref、base、head 与 run ID。

- 每个重写后的 beta/正式 release 都要有对应的 dispatch 绿灯 run ID；自动 push run 的绿灯
  不能当作该范围已验收。禁止用跳过范围检查、缩小 `base` 口径或改写 run 事件来冒充通过。
- 强推前先完成并合并所有历史修改，一次推送；需要多轮时每轮重新分派并记录。推送前按
  [GIT.md](GIT.md) 取得 `force-push`/`tag-move`/`delete-refs` 授权并保留备份。
- 重发历史版本时，旧 `v0.6.0-beta.1..3` 标签名不等于当前 `package.json` 版本，正常 pre-push
  的标签名规则会拒绝。仅在用户明确临时授权覆盖旧 Release 并记录相应授权后，才可用带旧对象
  `--force-with-lease` 的 `--no-verify` 推送这些历史标签；当前版本标签 beta4 与分支必须正常
  走钩子和 `test:release`，不得用 `--no-verify` 跳过新版本的测试。保留授权与 lease 证据。
- `v*` 标签触发的 Release workflow 仍必须成功；删除或覆盖重发 Release 只在用户明确临时授权时
  进行，并按发布后验收核对新资产哈希与渠道更新清单。
- 旧 tag 里的 `release.yml` 可能缺少当前的 `Verify published assets` 等步骤，不能改写旧 tag
  补步骤；对这类 tag 以实际成功日志中的 `Production-tested XPI verified: <sha256>` 与 GitHub
  资产 digest 一致为证据，最终更新清单与最新 beta 仍须通过本地或 CI 的资产验收，并在报告中
  如实列出旧 tag 未执行的新检查。

### 生产 XPI、哈希与渠道

- `pnpm test:prod` 先校验 XPI 包结构（manifest ID 与版本、bootstrap、主脚本、图标、
  Word dotm、样式编辑器资源、Fluent 文件、预设、WPS manifest 及文件），再在临时
  profile 中启动 Zotero 两次，检查插件从 XPI 加载、生产环境、启动失败列表、样式索引、
  引用生成和菜单本地化。测试先校验安装到临时 profile 的 XPI 与源 XPI 字节一致，
  结束后再次确认 XPI 未变化。成功后写入 `.scaffold/prod-tested.json`（XPI 路径、
  addonID、版本、SHA-256），失败或中断会清除旧记录。运行时日志保存在
  `.scaffold/prod-smoke.log`。
- `pnpm verify:prod` 校验标签与版本一致、生产回执匹配当前 XPI 路径、addonID、版本
  与 SHA-256，并校验当前渠道更新清单中同版本的 `update_hash` 为
  `sha512:<XPI SHA-512>`、`update_link` 指向预期下载地址。CI 在 `test:prod` 后不
  重建 XPI，上传的就是回执绑定的同一文件。
- 渠道由 `package.json` 版本决定。版本含 `-` 时为预发布，更新清单为
  `update-beta.json`，否则为 `update.json`。`zotero-plugin.config.ts` 的 `updateURL`
  指向 `releases/download/release/<清单>`，`xpiDownloadLink` 指向
  `releases/download/v{{version}}/banyan.xpi`。两份清单都发布到 `release` 标签，
  Zotero 依据 `update_hash` 校验下载的 XPI。
- 发布不可覆盖。发布步骤先列出全部 GitHub Releases，同名标签已存在时直接拒绝。
  工作流不包含删除或覆盖 Release 的逻辑，`verifyReleaseAssets` 也会拒绝本地与远端
  标签指向不同提交。已发布的标签、提交和产物不可变，重试不得删除或重建 `v*` 标签。

## 6. 线上验收

CI 的 `Verify published assets` 步骤执行 `verifyReleaseAssets.mjs`，检查以下内容：

- 本地标签与远端标签解析到同一提交。
- 从 `release` 标签下载对应渠道的更新清单，版本与标签一致，`update_hash` 等于下载
  XPI 的 SHA-512。
- XPI 的 `manifest.json` 版本与本地 `integration-manifest.json` 的 `pluginVersion`
  一致。
- XPI 内 `content/integration/Word/Banyan.dotm`、`integration-manifest.json`、WPS
  产物文件集合与逐文件字节、`WPS/addin-manifest.json` 与本地装配结果一致。

本地复验要求已完成集成装配（`addon/content/integration/integration-manifest.json`
存在）并且工作区有可用的 `origin` 远端：

```shell
pnpm verify:release-assets v<版本>
```

发布后还要人工核对 GitHub Release 上的 `banyan.xpi`、`release` 标签下的更新清单、
发布说明中的链接，以及 `CHANGELOG.md` 的 compare 链接和提交链接在标签发布后可以
解析。

若自动生成的 GitHub Release 说明漏掉 `CHANGELOG.md` 已列出的用户可见条目，可仅用
`gh release edit` 补回该用户条目，保持原 `publishedAt` 与预发布状态；不得借补条加入内部
纠错或调试说明。补条后需重新核对发布说明中的链接与 `CHANGELOG.md` 一致。

## 7. 失败处置

- **本地准备或门禁失败**：修复后重跑对应步骤。前端完整门禁失败，或门禁期间改动了
  产物、锁文件、子模块 pin 时都不会写入回执。Word 隐藏模块编译错误按发布阻塞处理，
  在 Word 子模块修复并提交新的 dotm 与 pin。WPS `--live` 失败在 WPS 子模块修复并
  提交 pin。回执缺失，或与当前 pin、摘要、锁文件不一致时，重跑
  `pnpm verify:frontends --full`。
- **严格预检或钩子失败**：按报错清理白名单外改动、未跟踪文件或暂存状态，保留严格预检。
  不用 `--no-verify` 或 WIP 标记绕过检查。`--pending` 只允许本地
  `pnpm release:postbump` 使用，不能用于 CI、普通校验或手工绕过 gitlink 不一致。
- **本地推送被拒**：`pre-push` 可能因新增历史中的 WIP 提交、标签移动/删除/非快进
  缺少授权记录，或 `pnpm test:release` 失败而中止。不要用 `pnpm authorize` 记录掩盖
  未获授权的操作，修复提交或测试后重新请求授权。
- **CI 发布前失败**：查看失败步骤与 `release-production-smoke-log` 工件。
  `pnpm test:prod` 失败或中断会删除 `.scaffold/prod-tested.json`。失败发生在
  `pnpm release` 之前时 GitHub Release 尚未创建，但已推送的 `v*` 标签不可移动、
  删除或重建，后续处置遵循 [GIT.md](GIT.md) 与
  [开发原则与工作流](../DEVELOPMENT_PRINCIPLES.md)。
- **CI 拒绝覆盖已有 Release**：查询 GitHub Releases 失败或同名标签已存在时，工作流
  立即中止。不要删除同名 Release、覆盖资产或重打标签，核对是否重复触发以及
  版本是否已发布，按不可变发布与授权边界由维护者决定后续版本。
- **CI 发布后验收失败**：`verifyReleaseAssets.mjs` 报告标签、更新清单哈希、XPI 版本
  或包内前端产物不一致时，发布不算通过。保留下载的 XPI、更新清单与本地装配状态，
  核对渠道文件、`release` 标签上的清单、`v*` 标签指向与本地构建。不要用覆盖 Release、
  替换资产或移动标签的方式消错，确认差异后按 [GIT.md](GIT.md) 处理。
- **检查退出码 3**：`check:release` 退出码 3 表示网络、配置哈希或契约不可判定，
  按失败处理。恢复网络或修正 `changelog.config.mjs` 与 `agent/changelog-types.json`
  后重跑，不能当作通过。
