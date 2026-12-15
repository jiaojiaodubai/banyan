# 宿主义务与验证映射

核心定义跨宿主的样式运行时契约；Banyan 插件负责在 Zotero/Gecko 中实现该契约。本文件
记录两者的职责边界、插件实现位置和验证入口。核心契约以工具链中 `@banyan/core` 的
[宿主集成契约](https://github.com/jiaojiaodubai/banyan-toolchain/blob/main/packages/core/dev/hostIntegration.md)
为准；真实 GUI 验收步骤保存在本地工作区，不随公共仓库发布。

## 职责边界

| 核心 `@banyan/core`                        | Zotero 插件                                                                                      |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| 加载样式、转译 helper、提取导出并校验契约  | 创建和销毁 Gecko 沙箱，限定可见全局对象                                                          |
| 管理参数、上下文视图、样式工具和 `console` | 从 Zotero 获取条目，并准备核心所需的数据形状                                                     |
| 校验输入、归一化输出                       | 实现 `parseHtml`、`readFile`、`resolveMultilingualItems` 三项必需能力，以及可选的 `resolveStyle` |
| 生成 `StyleMessage`、诊断和错误代码        | 将诊断路由至日志、编辑器反馈或用户对话框                                                         |
| 定义作者 API 和 schema                     | 提供 UI、请求调度和文档锁                                                                        |

## 核心义务映射

核心契约以 “Checklist for a new host” 定义的 C1–C6 为准。以下映射列出插件责任及主要
验证入口；测试只有在断言覆盖相应行为时，才能作为该义务的证据。

| 核心义务                              | 插件实现                                                | 验证入口                                                          |
| ------------------------------------- | ------------------------------------------------------- | ----------------------------------------------------------------- |
| C1：隔离策略                          | `src/modules/sandbox/runtime.ts`                        | `test/sandboxHost.test.ts`：全局对象与网络隔离                    |
| C2：runtime 与上下文原语              | `runtime.ts`、核心 `SandboxContext` 十个方法            | 核心 `coreContract.test.ts`；插件测试：只读视图、二进制桥接、超时 |
| C3：三项必需能力与可选 `resolveStyle` | `src/modules/sandbox/capabilities.ts`                   | 核心能力契约测试；插件测试；GUI HOST-01/01M                       |
| C4：条目形状                          | `src/modules/sandbox/items.ts` 的 `toBanyanItem()`      | 核心 host-owned item 测试及 `isBanyanItem` 测试                   |
| C5：诊断与错误路由                    | `src/modules/sandbox/index.ts`、`faults.ts`、日志       | 插件诊断和超时测试；GUI HOST-02                                   |
| C6：`assertReady`                     | `zoteroStyleHost.assertReady`、`assertHostCapabilities` | 核心 readiness 测试；GUI 启动装配冒烟测试                         |

工具链中 `@banyan/core` 的测试：
[`coreContract.test.ts`](https://github.com/jiaojiaodubai/banyan-toolchain/blob/main/packages/core/dev/node-host/coreContract.test.ts)。

## 沙箱实现

`src/modules/sandbox/runtime.ts` 中的 `geckoSandboxRuntime.createContext()` 负责创建
Gecko 隔离环境：

- 使用 `Cu.Sandbox` 和 null principal，并设置 `wantComponents: false`。
- 将 `Zotero`、`Components`、`Services`、`IOUtils` 和 `PathUtils` 设为不可用。
- 将 `fetch`、`XMLHttpRequest` 和 `WebSocket` 替换为拒绝访问的实现。
- 通过 `waiveXrays` 与 `cloneInto` 桥接数据；通过
  `Services.tm.dispatchToMainThread` 调度宿主任务。
- Gecko 的同步 `evaluate` 不支持可靠的超时中断；异步 `generate()` 超时由核心运行时处理。

## 宿主能力

| 能力                       | Zotero 实现                                                                                  | 失败行为                                     |
| -------------------------- | -------------------------------------------------------------------------------------------- | -------------------------------------------- |
| `parseHtml`                | 使用 `DOMParser`；片段包装在固定标识容器中后提取根节点                                       | 缺少 parser 或根节点时报告 `host-capability` |
| `readFile`                 | 以 `PathUtils.normalize` 规范路径，并限制在 `DataDirectory/banyan`；通过 `IOUtils.read` 读取 | 越界或非法路径时抛出普通 `Error`             |
| `resolveMultilingualItems` | 按 `z:uri` 解析，必要时回退到数字 itemID；读取合并后的存活条目并过滤已删除项                 | 非 Banyan 条目时抛出 `TypeError`             |
| `resolveStyle`（可选）     | 按 `INFO.id` 查样式索引，用 `IOUtils.readUTF8` 读出该样式文件，并把 `readFile` 原样交回      | id 未安装时返回 `null`，核心报 `unresolved`  |

样式以平铺文件存放在 `DataDirectory/banyan`，因此委派样式的“自有目录”与调用方是同一个
目录：`resolveStyle` 返回的 `readFile` 就是调用方使用的那个实现，不按样式再派生一套路径
规则。读取失败会抛出，由核心转成带原因的 `unresolved`；只有“索引里没有这个 id”才返回
`null`。

传入能力实现的参数必须先转换为宿主 realm 数据。跨 realm 的异步 utility bridge 由核心
处理；样式脚本不应通过对象展开复制条目。

## 条目准备

`src/modules/sandbox/items.ts` 的 `toBanyanItem()` 将 Zotero 条目转换为 Banyan 条目：

- `id` 为字符串，即 `String(zoteroItem.id)`。
- `z:uri` 是 Zotero 宿主私有扩展字段；核心只依赖公开的 `id`。
- 转换顺序为 `toJSON`、`stripExcludedFields`、`assignBaseFieldAliases`、
  `parseExtraMap` 和 `bindCreatorsExt`。
- `syncContextsWithLiveItems` 在调用 `generate()` 前刷新引用上下文。
- `getItemWithMergeFallback` 按 Zotero 的 URI 合并查找规则解析已合并条目。

文档条目检查和刷新不得写入文库或等待用户选择。修复请求单独打开 Zotero 窗口，
由主窗口保存本次扫描结果。只有用户点击「应用」后，才能将本次选中的条目加入
「我的文库」。取消、关闭、未选及不在本次列表内的条目均不写入。前端只接收处理
结果并更新文档。路由范围由 `test/documentItemsRoutes.test.ts` 检查，选择、恢复与
逐条失败由 `tests-node/documentItemsRepair.test.ts` 检查。

## 诊断与请求调度

- `logStyleMessage` 将 trace/info 写入调试输出；warn/error 同时写入调试输出和错误控制台。
  每条样式消息带有 `[style=<INFO.id> / <INFO.title>]` 前缀，便于定位批量加载问题。
- 仅 `generate-output`（`sourcePath === "generate()"`）会显示一次用户错误对话框。
- 样式迁移提醒由插件在索引加载结束时汇总。导入时加载失败的旧脚本在导入处提示。
  `src/modules/styleMigration.ts` 只检查声明，不改写脚本或向核心提供别名。同一会话中，
  索引重建会跳过已提示且旧声明未变的文件。沙箱执行和文档刷新不弹迁移提示。
  识别和路由见 `tests-node/styleMigration.test.ts`、`tests-node/styleWiring.test.ts`，
  原生弹窗和核心行为见 `test/styleMigration.test.ts`。
- `refresh` 的样式错误返回 HTTP 400 和 `invalid_params`；其他未处理错误返回 HTTP 500 和
  `internal_error`。
- 每个样式实例串行运行 `generate()`；refresh 另外使用 document/style 锁。

## 真实宿主验收

[窗口根节点测试](../test/dialogUIProperties.test.ts)在 Zotero 内对照宿主直接注册的节点，
检查字号、密度属性和子节点继承。条目树的实际显示、焦点和重开行为仍需在窗口中验收。

Node 测试不能覆盖真实 Gecko、原生窗口及 Zotero 数据库行为。发布候选至少应在目标
Zotero beta 上完成以下检查，并在 PR、issue 或验收记录中记录版本、步骤和结果。

| 检查         | 操作                                                                                        | 预期结果                                                              |
| ------------ | ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| 沙箱隔离     | 从样式读取 `Zotero`、`Components`、`IOUtils` 并调用 `fetch`                                 | 宿主全局不可用；网络调用拒绝执行                                      |
| 只读上下文   | 修改或删除 `contexts[0].id`，读取缺失属性                                                   | strict 模式下写入抛错；缺失属性读取为 `""`                            |
| 工具不可替换 | 覆盖 `loadResource`、`htmlToUnit` 或 `console`                                              | 核心安装的实现保持有效                                                |
| 参数校验     | 在设置或引注面板输入无效值                                                                  | 校验信息写入对应参数状态；面板保持可用                                |
| 列表默认值   | 保留含 validator 的空白 list 行                                                             | 来源标记为 `fieldValidation[field][row].source === "default"`         |
| 能力失败     | 移除 `parseHtml` 或模拟无 `DOMParser`                                                       | 报告 `host-capability`，不静默输出原始标签                            |
| 文件边界     | 只把文件放在 `banyan/` 根、同一 id 不存在于 `banyan/assets/` 时调用 `loadResource`          | 读不到根下文件；资源只从 `banyan/assets/<id>` 读取                    |
| 异步超时     | 令 `generate()` 返回永不 settle 的 Promise                                                  | 产生 `generate-timeout`，释放队列并重建实例                           |
| 诊断显示     | 调用 console 各级方法并声明重复 id 或非法参数                                               | 日志与编辑器反馈符合分级规则；trace 不进入 diagnostics                |
| 多语言刷新   | 执行 MT-08/MT-09 的合并及过期 URI 场景                                                      | 返回存活关联条目；重复条目合并；不可解析关系有提示                    |
| 样式委派     | 安装两个 `INFO.citationType` 相同的样式，其中一个声明 `STYLE_DEPENDENCIES` 并 `callStyle()` | 返回被调样式的输出；未安装时走回退并产生 `delegation.unresolved` 警告 |

HOST-01/01M、HOST-02 以及其他 GUI 用例的完整夹具和步骤保存在本地工作区（不随公共
仓库发布）。

## 跨 realm 对象生命周期

插件的各个对话框会分别打包一份模块；`Style` 实例的沙箱和异步回调属于创建它的
window/bundle。窗口关闭后实例的执行上下文已经不可用：`generate()` 可能永不 settle，
错误和超时也不会回到主窗口。

- 可执行实例的缓存必须留在创建它的 bundle 里（模块作用域），不要放进跨窗口共享的
  `addon.data`；共享索引只保存可序列化元数据。实现见 `src/modules/styles.ts` 的
  `styleInstances` 与 `src/utils/styleInstanceCache.ts`。
- 样式声明的条目菜单可执行项（`ITEM_FIELD_PRESETS.visible`、`ITEM_FIELD_VALIDATORS.check`）
  也只留在主窗口 bundle 的模块作用域（`indexedFieldPresets` / `indexedItemFieldValidators`）；
  共享的 `StyleFile` 只记录 `hasFieldPresets` 与 `itemFieldValidatorTypes` 这类可序列化
  的声明形状。运行时测试 `test/styleIndexIsolation.test.ts` 会递归检查共享索引中没有函数、
  窗口或文档引用。
- 对话框不得直接调用 `loadStyles()` / `indexLoadedStyle()`：这类操作会在对话框 realm
  里创建闭包。保存/导入后通过 `addon.api.reloadStyles()` 请求主窗口重建索引；item editor
  的保存期字段检查通过 `addon.api.runItemFieldChecks()` 在主窗口执行并返回纯数据报告。
  导入流程只写文件，由调用方请求重载。
- 索引变化时递增共享的 `epoch`（`addon.data.styles.epoch`），各窗口发现 epoch 变化后
  丢弃自己的实例，下一次读取时从文件重建。
- 对话框只需要可序列化数据时，优先走主窗口 API；不要把对话框内创建的实例交给主窗口。
- 模态窗口关闭前要完成它发起的沙箱运行，不要依赖关闭后的 window realm 继续执行。

## 资源生命周期契约

窗口、通知器、请求、子进程和宿主缓存对象都必须在创建它的 owner 销毁时释放；宿主只对
少数按 `pluginID` 注册的功能（自定义列、item pane section）自动清理，其余 API 没有 owner
跟踪。实现规则、`ResourceScope` 用法与测试配方见
[RESOURCE_LIFECYCLE.md](RESOURCE_LIFECYCLE.md)；下表把 owner 与验证证据映射到本文件的宿主
契约。

| 资源                                                    | owner（创建点）              | 释放点                                                                       | 验证证据                                                                                                              |
| ------------------------------------------------------- | ---------------------------- | ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| 主窗口 `document`/`window` 监听、窗口全局对象           | 主窗口（`onMainWindowLoad`） | `onMainWindowUnload`；`onShutdown` 遍历 `Zotero.getMainWindows()` 兜底       | `test/`：监听对称性 delta、`isObjectLeakingWindow`；真实 GUI：禁用/启用 ×10 后 `Notifier.getLeakedObserverIDs()` 为空 |
| 插件级 Notifier/Prefs observer、HTTP server、模块级缓存 | 插件（`onStartup`）          | `onShutdown`                                                                 | `test/`：Notifier/Prefs 泄漏列表相对基线无新增；真实 GUI：关闭/停用后 Debug 输出无 "belongs to leaked window"         |
| 外部连接表格、网站与本地授权的 Prefs observer           | 设置窗口                     | 关窗、切换窗口或停用插件时由 `releasePreferences` 释放                       | `test/externalConnections.test.ts` 在真实设置窗口检查授权同步、内置行保护、移除与重开                                 |
| 对话框宿主树与 observer、surrogate item                 | 对话框窗口（打开时）         | 该窗口 `unload`（必须在首个 `await` 之前注册）；surrogate item 同时 `unload` | `test/`：init 期间关窗后 opener promise 结算、泄漏列表无新增；`Zotero.Items.get(fakeId)` 为 `false`                   |
| HTTP 请求 body、限流桶、连接流                          | 请求（endpoint 入口）        | 响应写出/错误/断连；鉴权与体积上限放在读 body 之前                           | `tests-node/`：未信任来源在读体前被拒（spy 断言 body 未读）；真实 GUI：近 20 MB 请求的峰值观察                        |
| 延迟打开的窗口/进度窗                                   | 打开方（`open()`）           | `close()`/`shutdown`，并取消挂起的延迟定时器                                 | `tests-node/`：fake clock 下无 pending timer；真实 GUI：操作结束后无残留进度窗                                        |
| 子进程（ESLint 等）                                     | 发起窗口                     | 超时、kill、关窗、`onShutdown`                                               | `tests-node/`：注入 spawn + fake clock 断言超时后 kill；真实 GUI：关窗后任务管理器无残留 node 进程                    |
| 宿主缓存对象（`Zotero.Items.registerObject`）           | 创建它的对话框               | 对话框 `unload` / 重刷前 `Zotero.Items.unload(ids)`                          | `test/`：关闭后 `Zotero.Items.get(2_000_000_000 + i)` 为 `false`                                                      |

跨 realm 的可执行对象仍适用上一节：缓存留在创建它的 bundle，共享索引只保存可序列化元数据；
窗口关闭后不得再把该窗口创建的实例交给其他窗口。
