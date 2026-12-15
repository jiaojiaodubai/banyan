# 编码约定

> 本文件是代码修改的单一来源：文件与日志、类型与宿主 API、界面文案与本地化、
> lint/typecheck、生成文件。环境配置、仓库结构与代码归属见
> [CONTRIBUTING.md](CONTRIBUTING.md)；工作流与提交规则见
> [DEVELOPMENT_PRINCIPLES.md](DEVELOPMENT_PRINCIPLES.md)。

## 文件与日志

- 文件 I/O 使用 `IOUtils`，路径处理使用 `PathUtils`。
- 日志通过 `src/utils/logger` 的 `createLogger()` 输出；禁止直接调用 `console.log`、
  `console.error` 或 `ztoolkit.log`。记录错误时将 `Error` 作为第二个参数传入。
- 兼容处理只放在 `src/utils/compat/`，且必须已有源码证据证明是最新稳定版与 beta 之间的
  API 差异；不要添加面向更旧版本的兼容分支或推测性代码。

## 类型与宿主 API

- 使用 Zotero/Gecko API 前，先查 `zotero-types`；类型或行为不完整时，核对
  [Zotero 源码](https://github.com/zotero/zotero)（可在本地检出），并在 `typings/` 中补
  声明，不用局部 `as` 断言掩盖类型缺口。
- 比较 Zotero API 时，用 Git 对象检查稳定版 tag 与 `origin/main`；本地检出的 Zotero
  源码只作参考，忽略其中的工作树改动。
- 跨模块共享类型放在 `typings/`；模块私有类型留在所属模块，放在 import 之后、文件级
  常量之前。
- 样式作者契约由 `@banyan/core` 维护：`typings/{item,style,styleUtils,unit}.d.ts` 只
  re-export 核心类型；编辑器与 AI 工作区副本由 `pnpm gen:style-editor-dts` 生成。
  插件自有的样式索引形状放 `typings/styleIndex.d.ts`。

## 界面文案与本地化

- 界面文案写在各语言的 `addon/locale/<locale>/*.ftl`；文案 id 增删后运行
  `pnpm gen:i10n` 重新生成 `typings/i10n.d.ts`。中英文文案同步维护，不单改一侧。
- **编写本地化译名时，优先参考 Zotero 中的标准译法**：字段名、菜单项、按钮等沿用
  [Zotero 官方简体中文语言文件](https://github.com/zotero/zotero/tree/main/chrome/locale/zh-CN/zotero)
  的用词，不要按英文自造或直译。动手前先在该目录的 `.properties` 与 `.ftl` 中检索
  对应键值与英文原文，以源码为准，不凭记忆或社区习惯。本机 Zotero 安装包内也有同路径
  的语言文件，可直接查找。
- 插件自有功能需要与 Zotero 官方项区分时，可以在标准译名后加限定语，但不得另起
  译名。例：条目字段 `extra` 的标准译名是「其他」，Banyan 的 extra 值列命名为
  「其他字段」以区别于官方「其他」列，而不是「额外字段」。

## Lint、类型检查与构建

仓库有三个 lint/类型检查区域：

| 区域       | 配置或项目                                       | 命令                                                    |
| ---------- | ------------------------------------------------ | ------------------------------------------------------- |
| 插件主代码 | `eslint.config.mjs`                              | `pnpm lint:main` / `pnpm lint:fix:main`                 |
| 样式编辑器 | `addon/content/styleEditor/eslint.config.mjs`    | `pnpm lint:style-editor` / `pnpm lint:fix:style-editor` |
| 测试项目   | `test/tsconfig.json`、`tests-node/tsconfig.json` | `pnpm typecheck:tests`                                  |

完成代码修改后先运行 `pnpm lint:fix`，再运行 `pnpm lint:check`；构建与类型检查使用
`pnpm build`。提交前还要按 [DEVELOPMENT_PRINCIPLES.md](DEVELOPMENT_PRINCIPLES.md) 执行
完整门禁。

## TODO 与延期条件

写下待办前，先确认现在有具体阻碍，解除后有可执行的动作。能在本次范围内直接解决的就
直接处理。缺少明确条件的想法留在方案讨论中。代码注释和文档中的待办用连续三行表示。

```ts
// TODO: 收窄缓存中的创建者类型，移除 setCreator 调用处的断言。
// When: zotero-types 的 setCreator 声明接受 originalCreator。
// Why: 当前锁定的 4.1.3 缺少宿主和核心已支持的这个角色。
```

- 第一行写能验收的动作。`When` 写可观察的事件、版本或指标，`Why` 写当前缺少的能力、
  证据或依赖。各字段的第一行要能独立读懂。“以后”“有空”或单独的工单号无法说明边界。
- `pnpm check:todos` 列出位置与三个字段。缺字段、空值和常见占位词会让
  `pnpm lint:check` 失败。行首标记 `TODO` 和 `FIXME` 不区分大小写，也识别 `@todo`。
  扫描主仓库已跟踪和未忽略的新文件，包括 JS、TS、JSONC 注释，CSS、HTML、XHTML
  注释，FTL、YAML、PowerShell、Shell 与 Git 钩子中的整行井号注释，以及 Markdown
  围栏外的标记行和列表。子模块和被忽略的本地资料由各自维护者核对。
- 评审者逐条核对新增或改动的待办，确认条件可以判断，理由仍然成立。修改相关接口、
  升级依赖和准备发布时，维护者复查清单。条件已满足就执行并删除待办，已失效就说明
  原因并删除。仍受阻时记录新证据和下一次可判断的条件。脚本只检查结构和常见占位词。

## 生成文件与工具链

样式作者的 lint 规则与 `@banyan/core` 都由同一个已发布的工具链修订提供，修订号和产物哈希
记录在 `toolchain.lock.json`；依赖安装的是该修订的发布 tarball。

- `addon/content/styleEditor/eslint-plugin-banyan-style.mjs` 与
  `eslint-plugin-banyan-style.build.json` 是从工具链生成的副本；不要手改。
- `pnpm lint:check` 运行 `pnpm check:style-lint` 检查副本是否漂移。
- 要改规则或核心，去 `Banyan-Toolchain` 修改并发布新修订，更新依赖与 lock 后运行
  `pnpm gen:style-lint`。
- `pnpm check:generated` 核对 Fluent 类型、编辑器声明、预设和工具链资产。
  装配集成后再用 `pnpm check:generated:integration` 核对 WPS 清单。

## 本地路径与测试样例

- `pnpm check:privacy` 只扫描白名单扩展名的已跟踪文本内的路径串与日志名，不读取
  `.log` 等日志文件内容，也不扫描 `.yml` 等白名单外文件；样例可用同行或上一行独立
  注释豁免 `banyan:allow privacy -- <原因>; expires YYYY-MM-DD; approved-by <审批人>`，
  每条限一行，须有原因、审批人及合法未过期日期。多行断言用单行合成变量。
