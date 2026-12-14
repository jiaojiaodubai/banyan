# 贡献指南

本文面向第一次参与 Banyan 开发的贡献者，说明开发环境、代码归属和验证方法。

工作流与提交原则见[开发原则](DEVELOPMENT_PRINCIPLES.md)，代码、类型、文案和生成文件约定见
[编码约定](CODING_CONVENTIONS.md)，Git 钩子与逐 SHA 验收见 [Git 手册](maintenance/GIT.md)。
样式作者接口见[样式开发教程](Style%20Develop%20Tutorial.MD)，本地集成协议见
[本地集成指南](integrations/LOCAL_API.md)。

## 开发环境

- Node.js 24 及以上和 pnpm 10.24.0。CI 使用 Node.js 24。
- Git，用于管理 Word 和 WPS 前端子模块。
- 本地开发与真实宿主验收使用 Zotero beta。插件运行时最低版本以 `addon/manifest.json`
  为准，旧版本不属于持续验证目标。

### Zotero 平台版本

当前 `addon/manifest.json` 的 `strict_min_version` 为 `8.0`，对应 Firefox 140，
`zotero-plugin.config.ts` 的 esbuild `target` 为 `firefox140`，版本对应关系见
[Zotero 8 开发说明](https://www.zotero.org/support/dev/zotero_8_for_developers)。提高最低
支持版本时，在同一次改动中同步 manifest 与构建目标。

### 首次准备

以下命令完成克隆、依赖安装、子模块初始化和集成产物构建：

```shell
git clone https://github.com/jiaojiaodubai/Banyan.git
cd Banyan
pnpm install
git submodule update --init --recursive
pnpm integrations:build
```

`pnpm install` 通过 `prepare` 安装 Git 钩子。`integrations/` 下的前端源码由子模块提供，
`addon/content/integration/` 是构建产物，不提交。

复制 `.env.example` 为 `.env`，按本机环境设置 `ZOTERO_PLUGIN_ZOTERO_BIN_PATH` 和
`ZOTERO_PLUGIN_PROFILE_PATH`，再启动开发实例：

```shell
pnpm start
```

## 代码归属

| 路径                              | 职责                                                      |
| --------------------------------- | --------------------------------------------------------- |
| `src/modules/`                    | 插件功能模块，`sandbox/` 实现 Gecko 宿主适配              |
| `src/dialogs/`、`src/ui/`         | 对话框及可复用 UI                                         |
| `src/utils/`                      | 工具函数和已验证的宿主 API 兼容处理                       |
| `addon/content/`、`addon/locale/` | 界面资源与 Fluent 文案                                    |
| `typings/`                        | 插件共享类型、样式核心类型 re-export、Zotero API 补充声明 |
| `test/`                           | Zotero 进程内测试                                         |
| `tests-node/`                     | Node.js 测试                                              |
| `scripts/`                        | 代码生成器和开发工具                                      |
| `integrations/`                   | Word 与 WPS 前端子模块                                    |

样式加载、参数解析、输出归一化和诊断由 `@banyan/core` 负责。插件的
`src/modules/sandbox/` 提供 Gecko 沙箱、宿主能力和 Zotero 条目转换。核心与插件之间的宿主
接口及验证映射见[宿主义务与证据映射](HOST_OBLIGATIONS.md)。样式作者类型由核心仓库维护，
本仓库的 `typings/{item,style,styleUtils,unit}.d.ts` 仅 re-export 核心类型，编辑器和 AI
工作区副本由 `pnpm gen:style-editor-dts` 生成。跨模块类型放在 `typings/`，模块私有类型留在
所属模块。

## 测试

| 测试层        | 命令                                       | 适用范围                                                                         |
| ------------- | ------------------------------------------ | -------------------------------------------------------------------------------- |
| Node.js       | `pnpm test:node`                           | 解析、选择、校验、纯函数和样式 lint，包含 `tests-node/` 的监听与定时器对称性断言 |
| Zotero 进程内 | `pnpm test`（门禁和 CI 使用 `--no-watch`） | Gecko 沙箱、宿主 API、窗口生命周期和宿主泄漏断言                                 |
| 发布前        | `pnpm test:release`                        | 构建生产 XPI，在独立 profile 中启动并重启 Zotero，校验测试回执与更新清单         |
| 真实 GUI      | 本地手动验收记录                           | 原生窗口、焦点、剪贴板、菜单、设置和迁移                                         |

测试应覆盖本次修改影响的行为。核心契约测试验证核心 API，插件运行时测试验证 Gecko 适配，
真实 GUI 验收确认自动化测试无法覆盖的宿主交互。真实 GUI 的执行结果记录在 issue、PR 或
验收记录中，不写入测试规范。资源生命周期的回归断言使用确定性计数，不使用 GC 或字节阈值，
配方见 [RESOURCE_LIFECYCLE.md §6](RESOURCE_LIFECYCLE.md#6-测试策略与断言配方)。泄漏排查中的
GUI 观察只用于人工诊断，不能替代资源计数断言。

运行 Zotero 进程内测试或生产包冒烟前，确认已通过 `.env` 或环境变量提供
`ZOTERO_PLUGIN_ZOTERO_BIN_PATH`，并避免与其他 Zotero 实例或自动更新同时运行。

Zotero 进程内测试检查窗口根节点能否接入宿主。窗口实际显示、条目树焦点、UI 密度切换和重开后的
状态需要按任务做 GUI 手验，最少检查以下步骤：

1. 打开窗口并确认可见。
2. 在条目树中移动焦点并确认落点。
3. 切换一次 UI 密度并确认窗口跟随。
4. 关闭并重开窗口，确认状态正确且无残留。

修改字处理器前端时，在对应子模块中开发和验证：

- Banyan for WPS（`integrations/Banyan-for-WPS`）：运行 `npm ci` 和 `npm run build`。
- Banyan for Word VBA（`integrations/Banyan-for-Word-VBA`）：按子模块中的
  `test/Run-Tests.ps1` 和 `Import-BanyanDotm.ps1` 执行测试。

## 发布

发布准备、发布材料检查、标签与推送要求见 [发布流程](maintenance/RELEASE.md)。
