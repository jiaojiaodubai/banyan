# 资源生命周期与内存泄漏防治

> 本文件是 Banyan 插件"长期存活对象与注册"的单一事实源：谁持有、谁清理、在哪个钩子清理、
> 如何测试。`src/utils/lifecycle.ts` 的 `ResourceScope` 按本文件的契约使用；`AGENTS.md`
> 把生命周期、监听器/observer/定时器/窗口/子进程清理类任务路由到这里。
>
> 相关文档：[HOST_OBLIGATIONS.md](HOST_OBLIGATIONS.md)（宿主契约与验证证据）、
> [CONTRIBUTING.md §测试](CONTRIBUTING.md#测试)（测试层与命令）、
> [INCIDENT-REVIEW.md](templates/INCIDENT-REVIEW.md)（复盘模板）。
>
> 本文件只写长期有效的契约、易错点与配方；一次性的排查经过、具体修复过程以及当时的代码状态
> 属于本地工作区记录，不写进本文件。代码路径和符号是稳定锚点。

## 1. 为什么需要这份文档

插件运行在宿主进程里，资源跨越多个生命周期：主窗口、设置窗口、对话框、单个 HTTP 请求、
一次异步任务、一个子进程。每种资源都有 owner；一旦注册与解除不在同一处、或清理挂在错误的
生命周期上，泄漏不会在单次操作中暴露，而是随窗口重开、插件重载、文档切换缓慢累积，等到
用户或维护者察觉时已经难以定位。

更麻烦的是，这类缺陷在评审时往往"看起来都有清理"：代码里确实写了清理函数，只是被漏在某条
路径之外；或者注册发生在 `await` 之后，抢关时清理根本装不上。因此防治手段必须分三层，缺一
不可：

1. **需求阶段先问**（§5）：新增了哪个长期存活容器、key 的生命周期与上界、解除点在哪；
2. **编写阶段声明**（§2–§4）：在获取处把 teardown 写进 owner 的 `ResourceScope`，不写手清理清单；
3. **评审与测试验证**（§6–§7）：按失败层选回归测试，用确定性断言回到基线。

## 2. 所有权契约

### 2.1 谁是 owner

规则：**owner 是能覆盖资源寿命的最短生命周期对象**。资源不能挂在比它活得更久的容器上
（把窗口监听挂到插件全局 scope、把按文档的缓存挂到主窗口却不淘汰，都是反例）。

| 资源                                                                   | owner          | 创建点                                   | 释放点                                                                            | 失败路径                                |
| ---------------------------------------------------------------------- | -------------- | ---------------------------------------- | --------------------------------------------------------------------------------- | --------------------------------------- |
| 主窗口相关：document/window 监听、窗口全局对象、per-window bundle 状态 | 主窗口         | `onMainWindowLoad(win)`                  | `onMainWindowUnload(win)`；**`onShutdown()` 遍历 `Zotero.getMainWindows()` 兜底** | 插件禁用/升级不触发 unload，见 §3.4     |
| 插件级：Notifier/Prefs observer、HTTP server、模块级缓存、子进程       | 插件           | `onStartup`                              | `onShutdown()`                                                                    | 禁用/升级/卸载的唯一入口                |
| 对话框/面板：DOM 监听、宿主树、opener promise、surrogate items         | 对话框窗口     | 窗口打开时；unload 注册在首个 await 之前 | 该窗口的 `unload`                                                                 | 用户抢关、init 抛错、取消路径必须有兜底 |
| 设置窗口（prefs pane）                                                 | 设置窗口       | `onPrefsWindowLoad`                      | 该窗口的 `unload`，同时清空 `addon.data.prefs.window`                             | 关闭设置窗口后不得再持有 pane 文档      |
| HTTP 请求：body、限流桶、socket                                        | 请求           | endpoint 入口                            | 响应写出 / 错误 / 断连 / 超时                                                     | 鉴权与体积上限必须放在读 body 之前      |
| 代理连接：transport 与四条 stream                                      | 连接           | `bridgeConnection`                       | `connection.close()`；建连失败逐个回滚                                            | 半开流不能指望 GC 回收                  |
| 延迟打开的窗口、进度条                                                 | 打开方         | `open()`                                 | `close()` / shutdown / 该窗口 unload                                              | 延迟定时器句柄与已开窗口都要跟踪        |
| 子进程（ESLint 等）                                                    | 发起它的窗口   | spawn 时                                 | 进程结束 / 超时 / 关窗 / `onShutdown`                                             | 必须 kill 在飞进程                      |
| 宿主缓存对象（`Zotero.Items.registerObject`）                          | 创建它的对话框 | 创建 surrogate item 时                   | 对话框 `unload` / 重刷前                                                          | 必须 `Zotero.Items.unload(ids)`         |

三个补充：

- `onMainWindowLoad` 可能对**同一窗口多次触发**（重开窗口、插件重载后 `onStartup` 遍历
  `Zotero.getMainWindows()`）。每次创建新 scope 前必须先 dispose 旧 scope。
- `onShutdown` 在禁用、升级、卸载时执行，此后**不会再有** `onMainWindowUnload`；它是唯一
  能兜底的插件级清理点。
- 对话框的清理入口是它自己窗口的 `unload`；打开方不能假设"子窗口自己会清理干净"——打开方
  持有的 promise、窗口句柄和 surrogate item 由打开方负责。

### 2.2 注册即声明

**每个跨越当前函数生命周期的资源获取，都必须在获取的同一处把 teardown 声明给 owner。**
禁止"先获取、再在某个清理函数里按记忆逐个解除"：清单会漏，而且漏了没有编译期或测试期的
信号，只有下一次系统性的排查才会发现。

正反例形态：

- 反例：注册写在模块 A，解除写在一个"清理函数"里，而该函数只被某一条生命周期路径调用；
  另一条路径（例如插件禁用/升级）绕过它，同一 document 上就叠加了下一份注册。
- 反例：把窗口级注册只挂在窗口 unload 上，却假设插件禁用/升级也会触发 unload——两类入口
  是分开的（见 §3.4）。
- 正例：获取与释放在同一模块、同一生命周期回调里成对出现，释放需要的 id/Symbol 在获取时
  就地保存。
- 正例：DOM 监听一律经 `listen()` 生成 teardown 并交给 owner scope，add/remove 使用同一
  capture 标志、同一函数引用，不依赖"记得写 removeEventListener"。
- 所有权移交时（例如对话框把窗口句柄交给调用方），用 `scope.release(teardown)` 从旧 scope
  摘除，再由新 owner 登记；不要让两个 owner 都以为自己负责。

### 2.3 ResourceScope 用法与原语选择

`src/utils/lifecycle.ts` 是唯一入口，导出的原语如下：

| 原语                                      | 用途                                                                                                  |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `createResourceScope(label)`              | 在 owner 边界创建 scope；`label` 出现在清理失败日志里，用资源所有者命名（如 `document-items-dialog`） |
| `scope.defer(teardown)`                   | 登记任意清理函数；返回 teardown 本身，便于 `release()`                                                |
| `scope.release(teardown)`                 | 摘除但不执行，用于所有权移交                                                                          |
| `scope.dispose()`                         | 逆序执行全部 teardown，幂等；单个失败不阻塞其余                                                       |
| `scope.disposed` / `scope.size`           | 守卫与诊断；不要用于业务分支                                                                          |
| `listen(target, type, listener, options)` | 添加事件监听并返回移除函数；add/remove 自动使用同一 capture 标志                                      |
| `deferTimer(callback, delayMs)`           | `setTimeout` 的 teardown 版本；`setTimeout(..., 0)` 的延迟开窗同样适用                                |
| `acquireAll(openers)`                     | 批量获取一组 closeable 资源；任一 opener 抛错时回滚已打开项并重抛原始错误                             |

`ResourceScope` 的关键语义（实现见 `src/utils/lifecycle.ts`）：

- `defer()` 在 **`dispose()` 之后调用时立即执行 teardown**。这正是"`await` 期间 owner 被
  销毁"的正解，等价于 VS Code `DisposableStore` 的 `thenRegisterOrDispose`；不要自己再写
  `if (disposed)` 分支。
- teardown 必须幂等，且不得因一个失败影响其他清理；需要诊断时看 `label` 的日志。
- 逆序释放，因为后获取的资源可能依赖先获取的资源（行依赖表、表依赖根节点）。

窗口 + 对话框的典型形态：

```ts
import { createResourceScope, listen } from "./utils/lifecycle";

const scope = createResourceScope("document-items-dialog");
// unload 必须在首个 await 之前登记：抢关和 init 抛错都发生在 await 之后。
scope.defer(listen(window, "unload", () => scope.dispose(), { once: true }));

async function init(): Promise<void> {
  const tree = await initTree();
  // await 之后先确认 owner 还活着，再注册宿主观察者。
  if (scope.disposed || window.closed) {
    return;
  }
  scope.defer(() => tree.unregister());
}
```

原语选择：

- DOM 监听 → `listen()`，不要手写 `addEventListener` / `removeEventListener`（capture 标志
  漂移是经典遗漏）。
- 延迟动作 → `deferTimer()`；定时器回调里打开窗口时，窗口句柄本身也要进 scope 或进
  `Set<Window>`。
- 其他清理（observer id、子进程、窗口 `close()`、`Zotero.Items.unload`、缓存 `delete`）
  → `scope.defer()`。
- 批量获取、中途可能失败（例如一次打开多条代理流）：用 `acquireAll(openers)`。它按顺序打开
  一组 closeable 资源，任一 opener 抛错时按打开顺序 `close()` 已获取项后原样重抛，调用方
  不需要再手写回滚循环，也不允许在业务模块里复制另一套实现。

**`using` / `DisposableStack`：运行时可用，但只负责词法作用域内的资源**：

- 平台能力由 `addon/manifest.json` 的 `strict_min_version` 决定。当前下限是 Zotero 8，
  其 Mozilla 平台为 Firefox 140；显式资源管理（`using`、`await using`、`Symbol.dispose`、
  `DisposableStack`、`SuppressedError`）自 Firefox 134 起可用，因此在**受支持的宿主上
  运行时一定存在**（当前 Zotero 11 / Firefox 153 已实测）。
- 构建链：esbuild 的 target 仍是 `firefox115`，会把 `using` 降级为基于 `Symbol.dispose`
  的 try/finally 辅助函数；`DisposableStack` 不会被 polyfill，依赖宿主全局。因此采用
  `using` 不要求先改构建目标；若以后把 target 提到 `firefox140` 转为原生语法，需按新的
  最低宿主版本重新验证。
- 测试环境：CI 与推荐的测试基线是 **Node 24+**；本地 Node 24.24 与 26.13 实测均有原生
  `using`、`DisposableStack`、`AsyncDisposableStack`、`SuppressedError`，`pnpm test:node`
  在两者上均通过。Node 22 有 `Symbol.dispose` 但没有 stack 类、也没有原生 `using`
  （tsx 可降级 `using`），因此**不要把 Node 22 当作含这些特性的测试基线**；需要兼容
  Node 22 的运行环境时，共享源码只用不依赖 stack 类的那部分能力。
- 作用域不匹配：`using` 只覆盖块/函数生命周期，且不能用于脚本顶层（插件 bundle 由
  `loadSubScript` 加载，不是 module）。窗口、插件、对话框等 owner 级注册仍然必须用
  `ResourceScope`；所有权移交用 `release()`。`using` 只替代"获取与释放在同一函数内"的
  `try/finally`，替代不了 owner 契约。
- 不要把它暴露给样式作者，也不要在业务模块里各写一套封装。

采用规则：**函数内获取、同一作用域释放、且资源能提供 `Symbol.dispose`（必要时写薄包装）
时用 `using`；同一函数内的动态资源集合可以用 `DisposableStack`（测试基线 Node 24+）。
owner 级、跨阶段或需要移交的注册继续用 `ResourceScope`/`listen`/`deferTimer`。**
`ResourceScope` 是 owner 契约，不是引擎能力的降级。

### 2.4 宿主 API 的自动清理边界

Zotero 少数 API 会按 `pluginID` 跟踪 owner：样式声明注册的自定义列、通过 `registerSection`
注册的 item pane section 等，在插件禁用/卸载时由宿主自动移除。**其余 API 没有这个语义**，
必须自己注销：

- `Zotero.Notifier.registerObserver` / `Zotero.Prefs.registerObserver`：保存返回的
  id/Symbol，在 owner 销毁时 `unregisterObserver`；
- 主窗口 `document` / `window` 上的 `addEventListener`：用 `listen()` 或保存同一函数引用；
- `setTimeout` / `setInterval`、`Services.ww.openWindow`、`Cu.Sandbox`、
  `Zotero.Items.registerObject`：句柄/对象都是"谁创建谁释放"。

判断方法：先查该 API 的文档和源码有没有 owner 跟踪；没有就当作裸资源处理。不要用"宿主应该
会清理"作为理由：只有确认有 `pluginID` 跟踪的 API 才能省掉注销，其余一律显式释放。

## 3. 易错任务备忘：hook、await、窗口全局对象

### 3.1 async 初始化 + unload 注册

规则：**`unload` 监听必须是 `init()` 的第一条语句，或模块顶层**，不能放在任何 `await`
之后。抢关和 init 抛错都发生在注册之前，晚注册等于没有兜底。

- 反例形态：async `init()` 先做 UI 属性、读 IO、`await` 建树，`unload` 监听到函数末尾
  才注册。用户在 `await` 期间关窗、或 init 同步抛错，unload 永远装不上：宿主树/观察者无法
  注销，死窗口文档被树持有，此后每个宿主事件都回调死树；打开方的 `await promise` 永不
  结算，闭包长期持有整篇文档的上下文数据。
- 正例：`unload` 注册放在模块顶层或 `init()` 第一条语句；打开方保留窗口句柄并挂一次性
  `unload` 结算 promise；打开方在结算路径里同时注销自己创建的宿主对象。
- 区分"导航型 unload"与"真实关闭"：窗口从初始 `about:blank` 导航到真实文档也会触发一次
  unload，打开方不能据此提前结算（保存文档根节点或等真实文档加载完成再判定）。
- `await` 之后要碰窗口/DOM 时，先守卫：

  ```ts
  if (scope.disposed || window.closed) {
    scope.dispose();
    return;
  }
  ```

  窗口包装器可能已被 DeadObjectProxy 取代；不要读死 wrapper 的属性，用
  `isWindowAlive()`（`src/utils/window.ts`）或提前保存的 DOM 根节点判定。

### 3.2 await 之后注册/使用资源

- 任何 `await` 之后才拿到的注册，必须走 `scope.defer()`：scope 已 dispose 时 teardown
  立即执行；或者先 `if (scope.disposed) return`。
- 插件级异步任务（shutdown 期间仍在飞）用 `addon.data.alive` 守卫：`onShutdown` 把它置
  false 后，不得再注册、回调或写共享状态。
- **不要用局部 flag / `initialized` / ref 抑制重复初始化**。那是把重复注册藏起来，而不是
  拆掉旧注册；React 官方文档明确警告 "Don't use refs to prevent Effects from firing"。
  正确做法是 dispose 旧资源后再 setup，或把绑定移到 owner 生命周期里只执行一次；对重复
  重建的静态控件用属性赋值（`onclick =`，重复赋值不会累加），handler 在触发时读当前实例，
  而不是每次重建都 `addEventListener`。
- 请求、子进程、流这类可取消工作用 `AbortController`：每个 owner 一个 controller；
  `AbortSignal` 一次性，不要共享全局 controller。超时用 `AbortSignal.timeout(ms)` 或
  宿主 API 自带的 `timeout`/`signal` 选项。

### 3.3 窗口上的全局对象与 per-window bundle 状态

- `window.ZoteroPane`、挂在 `document` 上的监听、模块级的 per-window 状态都随窗口关闭
  失效。窗口关闭后仍可达的引用 = 整棵窗口文档、React 树、沙箱的泄漏根。
- 每个窗口 bundle 有独立的模块作用域。插件重载时，旧 bundle 的监听器若仍挂在同一个
  document 上，旧闭包按引用钉住旧 bundle（含 `@banyan/core` 的初始化状态）。`WeakMap`
  和模块级容器都是 per-bundle 的，所以"重载后清理"必须**遍历当前窗口、拆当前 bundle 的
  注册**——这正是 `onShutdown` 要做的。
- 可执行对象（沙箱实例、React root、DOM 引用、window）只留在创建它的 bundle 模块作用域；
  共享的 `addon.data` 只放可序列化元数据（见 [HOST_OBLIGATIONS.md](HOST_OBLIGATIONS.md)
  的"跨 realm 对象生命周期"）。
- 对话框需要主窗口能力时走 `addon.api`（`reloadStyles`、`runItemFieldChecks`）请求主窗口
  执行，不要把对话框内创建的实例交给主窗口。

### 3.4 hook 生命周期语义（最容易踩的一条）

Zotero 的 bootstrap 生命周期里，**禁用、升级、降级、卸载都只调用 `shutdown()`，不会发
`onMainWindowUnload`**。后者只在主窗口真正关闭时触发（Zotero 源码 `plugins.js` 的
`onDisabled` / `onInstalling` 只 `_callMethod(addon, "shutdown")`；`notifyMainWindowUnload`
只从主窗口关闭路径进入）。

禁用时宿主不会清空 `mainWindows`，重新启用也不会重发 `onMainWindowLoad`；插件自己在
`onStartup` 遍历 `Zotero.getMainWindows()` 调 `onMainWindowLoad`。所以漏在 `onShutdown`
里的窗口级注册会在每一轮重载上叠加，而不是被窗口关闭自然回收。

| 触发场景                     | 宿主调用                     | 插件必须完成                                                                                                                                                |
| ---------------------------- | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 主窗口关闭                   | `onMainWindowUnload(win)`    | dispose 该窗口 scope：document/window 监听、timer、window 引用、由该窗口打开的对话框句柄                                                                    |
| 插件禁用/升级/卸载           | `shutdown()`                 | dispose 插件 scope；**遍历 `Zotero.getMainWindows()` dispose 每个窗口 scope**；关闭对话框和进度窗；停 HTTP server；kill 在飞子进程；清模块级缓存与 observer |
| 新主窗口打开、重载后重新启用 | `onMainWindowLoad(win)`      | 创建该窗口的 scope；同一窗口重复调用时先 dispose 旧 scope                                                                                                   |
| 设置窗口打开/关闭            | `onPrefsWindowLoad` / unload | 创建 prefs 窗口 scope；unload 时 dispose 并清空 `addon.data.prefs.window`                                                                                   |

Zotero 官方开发文档对两条路径都有明确要求：`onMainWindowUnload` 时必须移除对窗口及其内部
对象的所有引用、取消定时器，否则每次关窗都有泄漏风险；`shutdown()` 必须移除全部功能。
两者是**不同**的入口，不能只写一个。

## 4. 常见泄漏场景清单（按模块形态）

### 4.1 长生命周期 EventTarget 监听

- **识别信号**：监听挂在 `document`/`window` 而不是组件自己的 DOM；解除只出现在
  `onMainWindowUnload` 而 `onShutdown` 没扫窗口；`removeEventListener` 用匿名函数或
  capture 标志不一致；重载或重开窗口后监听数量增长。
- **正确形态**：`listen(target, type, listener, options)` 返回的 teardown 进窗口 scope；
  `onShutdown` 遍历 `Zotero.getMainWindows()` 执行每个窗口的 scope。不要让"窗口关闭会
  顺带回收"成为禁用路径的借口。

### 4.2 Notifier / Prefs observer

- **识别信号**：`registerObserver` 找不到对应的 `unregisterObserver`；observer 闭包捕获
  window、document、宿主树、表格 helper；关闭后仍有 item/collection 事件回调；
  Debug 日志出现 "belongs to leaked window"。
- **正确形态**：acquisition 时保存返回的 id/Symbol，紧挨着
  `scope.defer(() => Zotero.Notifier.unregisterObserver(id))`；每次注册恰好一次注销。
  `Zotero.Notifier.getLeakedObserverIDs()` / `Zotero.Prefs.getLeakedObserverNames()` 是
  宿主自带的便宜探针，可直接用于测试基线。

### 4.3 模块级 Map（字符串 key）

- **识别信号**：模块级 `const cache = new Map()`；key 是路径、documentId、styleId 这类
  字符串；只有 shutdown 时的 `clear()`；没有 `delete`、TTL 或上限常量。
- **正确形态**：显式淘汰——在"key 必然失效"的事件上 `delete`（对话框关闭、文档关闭、
  样式删除、改名/另存为），并给容器加上界（`MAX_*` + 最旧淘汰 + `lastUpdated`）。字符串
  key 不能靠 `WeakMap`（只接受对象/非注册 symbol），也不能靠 GC。通用实现见
  `src/utils/lruMap.ts`：`maxEntries` 限制存活条目，`canEvict` 保护正在使用的条目，
  `onEvict` 让 owner 顺带释放外部状态（例如刷新打开中的树）。
- **整包生命周期的容器**：如果 Map 的生命周期确实等于整个 bundle/插件（例如每个对话框
  bundle 一份、随窗口关闭释放），用文件顶部 `/* memory: allow-module-map -- <理由> */`
  或行尾 `// memory: ok` 显式说明；`scripts/checkMemoryPatterns.mjs` 会读取这些白名单。

### 4.4 缓存无 eviction

- **识别信号**：缓存类只有 `get/set`；删除/改名路径只递增 `epoch`；缓存值持有沙箱、React
  root、DOM 或 window 引用；缓存大小没有上限。
- **正确形态**：给缓存加 `delete(id)`，在删除/改名/覆盖路径紧挨着索引更新调用；`epoch`
  只解决"陈旧"，不解决"失效"，两者都要。用测试断言被删 id 的 `get()` 为 `undefined`、
  缓存条目数有界。

### 4.5 重建 React 组件重复绑定

- **识别信号**：重建 UI 前无条件 `addEventListener`；handler 闭包捕获本次创建的 helper /
  React root；点击一次触发 N 次动作；宿主组件库从不 unmount 旧根。
- **正确形态**：绑定移到 pane/窗口生命周期里只执行一次（用 `onclick =` 赋值替换
  `addEventListener`，重复赋值不会累加），handler 在触发时读当前实例；重建组件只做就地
  重绘/失效，不再新增监听。不要用 flag/ref 跳过第二次 setup。

### 4.6 延迟 timer

- **识别信号**：`setTimeout` 的句柄没有保存；延迟回调里打开窗口或写状态；`close()` 不
  `clearTimeout`；两次 `open()` 都通过检查并互相覆盖句柄。
- **正确形态**：用 `deferTimer()` 或保存 timer id，在 `close()`/`dispose()` 里取消；打开
  的每个窗口/句柄都进 `Set<Window>`/scope，关闭时遍历；`open()` 要幂等，不能靠"再排一个
  延迟回调"覆盖。延迟回调执行前还要再查一次 owner 是否已关闭。

### 4.7 子进程 / 流 / 窗口句柄

- **识别信号**：`Subprocess.call` / `exec` 无 `timeout`、无 abort；多资源数组一次打开，
  中途失败没有逐个回滚；`close()` 只处理 happy path；延迟打开的窗口未进任何跟踪集合。
- **正确形态**：起进程就带超时（`Promise.race` + kill，或宿主/moz 的 timeout 选项），
  上一个仍在飞的进程先 kill；每个连接的所有流在失败时逐个 `close()`，并关闭 transport；
  窗口打开进 scope 或 `Set<Window>`，shutdown 遍历关闭。

### 4.8 sandbox 实例瞬时峰值

- **识别信号**：循环里对每个文件 `createStyle`，全部塞进临时数组后才比对 filename；同一
  时刻 O(文件数) 个 realm 存活；触发点很密（每次导入、编辑器每次保存）。
- **正确形态**：先用**磁盘文件名**与索引比对（`planStyleLoad`），索引命中的文件直接复用
  元数据、不读文件也不建沙箱；未命中的才读取并立即索引、随后丢弃可执行实例，把同时存活
  实例压到 O(1)。不要在读取之后再比对 `INFO.id`：那要求先建沙箱，等于先把峰值建出来。
  重复 id 仍按 `updated` / 规范文件名裁决。测试断言"未变更文件创建数 == 0"而不是断言堆大小。

### 4.9 宿主缓存对象（registerObject）

- **识别信号**：`Zotero.Items.registerObject` / 类似宿主全局缓存写入后没有 `unload`；
  假 id 区间或随机 key；关闭、取消、应用路径都不清理；之后 `Zotero.Items.get(id)` 还能
  返回假条目。
- **正确形态**：在统一的结算/关闭路径（`finally` 或 resolve helper）里
  `Zotero.Items.unload(ids)` 并清空本地行映射；抽成 helper 供重刷和关闭共用。测试断言
  关闭后宿主 `get()` 为 `false`。

### 4.10 反模式速记（不要用）

- 不要用 `WeakMap` 解决字符串 key 的缓存（`documentId`、路径都不行）。
- 不要用 `removeAllListeners()` / 全局清空做兜底：会误删其他模块/插件的注册。
- 不要用匿名函数 `removeEventListener`：必须用同一函数引用；优先 `listen()`。
- 不要用 `WeakRef` / `FinalizationRegistry` / GC 回调做清理或断言（不可靠，见 §6）。
- 不要用 flag/ref 抑制重复初始化；不要用 `set X = null` 当生命周期规则（Gecko 的根因是
  所有权与引用链，置空既不必要也不充分）。
- 不要把可执行对象放进跨窗口共享的 `addon.data`；不要靠 GC 回收宿主/XPCOM 句柄。

## 5. 需求阶段自检（写需求、评审需求时问）

1. **新增了哪个长期存活的容器或注册？** 它是模块级、窗口级还是请求级？owner 是谁？
2. **key 的生命周期是什么？** 由哪个事件删除（对话框关闭/文档关闭/样式删除/另存为）？
   容器是否有上界（MAX/TTL/LRU）？超界时淘汰谁，对用户可见行为是什么？
3. **新增监听/observer/timer/子进程/流/window 的解除点在哪一行？** 它和获取写在同一处、
   进了同一个 scope 吗？还是又写进一份手清理清单？
4. **这个注册/使用是否发生在首个 `await` 之后？** 抢关、init 抛错、用户取消时会发生什么？
   打开方 promise 会不会永不结算？
5. **窗口关闭、插件禁用/升级、重载三条路径分别验证过吗？** `onShutdown` 是否会遍历已
   打开的窗口？对话框/进度窗会被关闭吗？
6. **是否把不可序列化对象带进了共享层？** 沙箱实例、React root、DOM、window 引用是否只
   留在创建它的 bundle？跨窗口通信是否走 `addon.api`？
7. **新增的子进程/流/窗口是否有超时与取消？** 失败/关窗时是否 kill/close 所有可能并发
   打开的资源？延迟回调执行前会再检查 owner 吗？
8. **有没有用 flag/ref/`initialized` 抑制重复初始化或重复绑定？** 如果有，替代的 dispose
   路径是什么？
9. **新增了宿主缓存对象或全局 id 吗？** 对应注销 API 是什么？关闭/取消路径调用了吗？
10. **测试怎么断言回到基线？** 监听差为 0、`map.size`、`scope.size`、窗口枚举、宿主
    `get(id) === false`、子进程退出——哪一层跑？是否需要 fake clock 或 deferred？
11. **最坏输入下量级是多少？** 文档数、样式数、请求体大小、打开次数的最坏组合下，临时
    峰值与缓存上限分别是多少？需要限额/分页/限流吗？
12. **这条路径将来加一个异步步骤，现有清理还成立吗？** 如果成立需要什么守卫；如果不成立，
    现在就按异步形态写。

## 6. 测试策略与断言配方

### 6.1 按失败层选测试

| 层                       | 适用                                                                                 | 命令               | 不适合                             |
| ------------------------ | ------------------------------------------------------------------------------------ | ------------------ | ---------------------------------- |
| Node（`tests-node/`）    | 纯逻辑、监听/定时器对称性、LRU/缓存生命周期、可注入的 clock/spawn、promise settle    | `pnpm test:node`   | 真实宿主对象、窗口/observer 行为   |
| Zotero 进程内（`test/`） | 宿主 API、真实窗口/对话框、Notifier/Prefs 泄漏计数、窗口枚举、close-during-init 竞态 | `pnpm test`        | 字节级/堆级断言                    |
| 手工 GUI（本地验收记录） | `about:memory`、GC/CC 日志、禁用/启用 ×N 后的 Debug 输出、无法自动化的原生交互       | 按本地验收步骤执行 | 作为提交门禁（慢、抖动、依赖环境） |

确定性优先的断言：监听数差、`map.size`、`scope.size`、窗口枚举、`Zotero.Items.get(id)`、
子进程存活、promise 是否在超时内 settle。**不要依赖 GC**：`WeakRef.deref()` 可能永远不
返回 `undefined`，`FinalizationRegistry` 回调可能不执行，`Cu.forceGC()` 后对象也不保证
被回收；GC 只能做兜底或诊断。**不要断言绝对字节/RSS 阈值**：V8/Gecko 的堆与碎片随版本、
时机抖动，只能比较同一测试内的 delta 或趋势。需要 spy/fake clock 时优先手写最小 fake
（约 30 行）；引入新测试依赖需按仓库依赖规则单独评估，不为单个测试扩大依赖面。

测试配方示例：

- `tests-node/lifecycle.test.ts`：记录型 `EventTarget` 做注册/注销对称性断言；
- `test/extraValueColumn.test.ts`：用桩替换宿主注册表，断言 register/unregister 次数；
- `tests-node/lruMap.test.ts`：有界淘汰（`MAX+1` 淘汰最旧、`canEvict` 保护在用条目）；
- `test/preferencesTable.test.ts`：重复重建只绑一次点击行为；
- `test/serverBodyLimit.test.ts`、`tests-node/rateLimit.test.ts`：不可信请求在读体前被拒。

其它 flake 规则：窗口关闭是异步的，必须轮询 `isObjectLeakingWindow(root)`（Zotero 自己的
测试用 50 ms 间隔、20 s 上限），不要固定 sleep；关窗前保存 DOM 根节点，关闭后不要读死
wrapper 的属性；Mocha 默认 10 s，泄漏/竞态用例显式 `this.timeout(30000)`；枚举
`Services.wm` 时按 URL/name 过滤测试页自身；`afterEach` 强制关闭本用例打开的窗口。

### 6.2 断言配方（最小可用）

**A. 监听对称性记录器（tests-node）**：在测试边界包装 `addEventListener` /
`removeEventListener`，只断言本次操作窗口内的 delta。宿主加载时自己会挂监听，绝对计数
不可断言。

```ts
const track = trackEventTarget(target); // 记录 add/remove，restore() 恢复原型
try {
  registerSomething(target);
  assert.isAbove(track.activeCount(), 0);
  unregisterSomething(target);
  assert.equal(track.activeCount(), 0, "no listener may outlive its owner");
} finally {
  track.restore();
}
```

**B. 宿主泄漏基线（`test/`）**：先取基线，操作后断言相对基线无新增。

```ts
const notifierBefore = new Set(Zotero.Notifier.getLeakedObserverIDs());
const prefsBefore = new Set(Zotero.Prefs.getLeakedObserverNames());
const root = win.document.documentElement; // 关窗前保存
win.close();
await waitForCallback(
  () => Zotero.Utilities.Internal.isObjectLeakingWindow(root),
  50,
  20,
);
assert.deepEqual(
  Zotero.Notifier.getLeakedObserverIDs().filter(
    (id) => !notifierBefore.has(id),
  ),
  [],
  "no notifier observer from the closed window",
);
assert.deepEqual(
  Zotero.Prefs.getLeakedObserverNames().filter(
    (name) => !prefsBefore.has(name),
  ),
  [],
  "no pref observer from the closed window",
);
```

**C. close-during-init 竞态（`test/`）**：用 deferred 卡住 init 的 await，在窗口
`load` 监听里关窗（页面自己的 `load → init()` 已先注册，此时它正停在第一个 await），再用
`Promise.race` 设兜底超时；断言 opener 在 5 s 内 settle 且泄漏基线不变。

```ts
const resultPromise = openDialog("test.pdf", contexts);
const win = await waitForWindow(url);
win.close(); // 在 initTree 的 await 窗口内关窗
const result = await Promise.race([
  resultPromise,
  delay(5000).then(() => {
    throw new Error("opener never settled");
  }),
]);
assert.isNull(result);
```

**D. 延迟开窗（`test/`）**：`open(); open(); close();` 后等 100 ms，枚举
`Services.wm.getEnumerator("")` 按 URL 过滤，断言没有残留的进度窗；再等 1 s 确认没有在
close 之后冒出来。

**E. 定时器/活跃句柄（tests-node）**：给被测对象注入 clock 与 `openWindow`，用 fake clock
断言 `countTimers() === 0`；或对 `process.getActiveResourcesInfo()` 做同一测试内的 delta
（只比较不是 Node 自身资源的类型，且在 `after()` 里等一个 `setImmediate`）。

**F. GC 兜底（可选，必须在独立进程）**：只对"对象 key 的缓存/实例确实不可达"用
`--expose-gc` + `WeakRef`，按 `gcUntil` 重试 10 次（Node core 自己的测试也这样做，因为
一次 GC 不保证回收）；断言 `ref.deref() === undefined`，不要断言 finalizer 回调。不要放
进 pre-commit，也不要与普通测试混跑。

### 6.3 泄漏场景 → 测试层 → 最小断言

| #   | 泄漏形态                                                   | 主测试层                         | 最小有效断言                                                                            |
| --- | ---------------------------------------------------------- | -------------------------------- | --------------------------------------------------------------------------------------- |
| 1   | 长生命周期 document/window 监听在重载或重开窗口后重复/残留 | Zotero 进程内                    | 记录器 delta：unregister 后该 window 新增监听回到 0；两轮 load→unload→load 每轮计数相同 |
| 2   | async 初始化期间 owner 被关闭，清理注册丢失                | Zotero 进程内                    | 在 load 里 close，opener promise 5 s 内 settle；Notifier/Prefs 泄漏列表相对基线无新增   |
| 3   | 模块级 Map 以字符串 key 增长，无淘汰                       | tests-node（先抽通用 LRU）       | 插入 MAX+1 个 key 后 `size <= MAX` 且最旧 key 被淘汰；删除事件后条目被移除              |
| 4   | 重建 UI 组件时重复绑定事件                                 | Zotero 进程内                    | 连续重建两次后模拟一次点击只执行一次动作；监听数不随重绘增长                            |
| 5   | 缓存只有 get/set，被删除/改名对象仍被持有                  | tests-node                       | `delete(id)` 后 `get(id, 任意 epoch) === undefined`；缓存条目数有界                     |
| 6   | 为未变化输入重建重型实例（沙箱、编译产物）                 | Zotero 进程内（计数包装）        | 无变更重载时创建次数 == 0（或 == 变更数），而不是输入总数                               |
| 7   | 鉴权/校验前缓冲大请求体                                    | tests-node（抽纯判定函数）       | 未信任来源 + 超限 body 在读取前被拒；spy 断言 body 读取未被调用                         |
| 8   | 建连中途失败留下半开句柄                                   | tests-node（DI open/close）      | 第 N 个 open 抛错后 `opened.length === closed.length`，且 transport 被关闭              |
| 9   | 延迟 timer 打开未跟踪的窗口/句柄                           | tests-node（注入 clock）+ 进程内 | `open(); open(); close()` 后 pending timer 为 0、所有已开窗口 closed；枚举无残留窗口    |
| 10  | 宿主全局缓存对象注册后不注销                               | Zotero 进程内                    | 关闭后宿主 `get(该假 id)` 为 `false`；重复打开不累积注册                                |
| 11  | 子进程无超时/取消                                          | tests-node（DI spawn + clock）   | 进程永不退出时，超时后 kill 被调用、promise settle；关窗/dispose 时在飞进程被 kill      |

说明：第 6、7、8、9、11 项通常需要先把启动/定时/网络逻辑抽成可注入的 helper（clock、
spawn、openWindow、open/close 工厂）；把可测试性作为实现的验收条件之一，而不是事后补测。
第 3、5 项是纯函数，优先在 tests-node 锁死。

### 6.4 测试反模式

- 不要在断言里依赖 GC/弱引用；不要把 `Cu.forceGC()` 后"对象没被回收"当作产品缺陷的唯一
  证据（Gecko 的 GC/CC 同样不确定）。
- 不要写绝对字节数、RSS、堆快照阈值；不要在 pre-commit 跑堆快照（慢且抖）。
- 不要用固定 sleep 等窗口关闭或异步清理；用轮询/`waitForCallback`。
- 不要用 `--exit` / `--forceExit` 掩盖悬挂；Mocha 没有内置 open-handle 检测，悬挂本身
  就是线索。
- 不要断言宿主自己添加的绝对监听数/窗口数；只断言本次操作的 delta。
- 不要在 tests-node 里直接依赖真实 `Components` / `Services`：像
  `tests-node/itemEditorWindow.test.ts` 那样打桩，或把逻辑抽成纯函数。

### 6.5 静态检查（`check:memory`）

`scripts/checkMemoryPatterns.mjs` 检查两类可以由语法确定的问题，随 `pnpm lint:check`
运行（`pnpm check:memory`）：

- **error `await-unload`**：async 函数内、首个 `await` 之后才注册
  `addEventListener("unload", ...)`；
- **warning `module-map-no-eviction`**：模块级 `const`/`let` 的 `new Map()`（含
  `as Map<...>`）在文件内没有针对**这个 map 本身**的淘汰信号。证据必须点名该 map：
  `map.delete()`/`map.clear()`，或 `map.size` 与字面量/上限标识符比较；文件里随便一个
  `Math.max(...)` 不再算数。

抑制方式有三种，评审时必须确认淘汰点或写下整包生命周期理由：

1. 行尾 `// memory: ok`（只抑制该行）；
2. 文件顶部 `/* memory: allow-module-map -- <理由> */`（必须写理由，否则视为未抑制；
   多行块注释的 `*` 缩进可以，不需要写成单行）；
3. 工具内的 `MODULE_MAP_FILE_ALLOWLIST`：只用于引入规则时已存在的文件，理由写在工具里
   而不是声明旁。给这类文件做无关改动时，顺手把条目迁成第 2 种。

warning 不会让检查失败。白名单注释是源码改动，与引入它的代码改动放在同一提交。

## 7. 代码评审 checklist

- [ ] 每个新增长期存活的监听/observer/timer/流/子进程/窗口，都在获取处声明了 teardown 并
      进入 owner 的 `ResourceScope`？
- [ ] `unload` / `close` / `shutdown` 的注册在首个 `await` 之前？`await` 之后有
      `scope.disposed` / `window.closed` / `addon.data.alive` 守卫？
- [ ] 窗口关闭、插件禁用、升级重载三条路径都清理？`onShutdown` 是否遍历了
      `Zotero.getMainWindows()` 与已打开的对话框/进度窗？
- [ ] 模块级 Map/缓存有 `delete`、上限或 TTL？字符串 key 没有依赖 `WeakMap` 或 GC？
- [ ] 重复渲染/重复初始化路径不会重复绑定？没有用 flag/ref 抑制 setup 来掩盖旧注册？
- [ ] 延迟 timer 有句柄且 `close()` 会取消？失败路径会回滚已打开的所有句柄？
- [ ] 子进程/流有超时与取消？关窗/dispose 时会 kill/close 在飞资源？
- [ ] 没有把沙箱、React root、DOM、window 等可执行对象放进共享 `addon.data` 或跨窗口
      缓存？
- [ ] 宿主缓存对象（`registerObject` 等）在关闭/取消/应用路径正确 `unload`？
- [ ] 有对应回归测试（对称性/宿主泄漏/竞态），断言回到基线且不依赖 GC/字节阈值？文档
      （HOST_OBLIGATIONS、本文件、复盘模板）需要同步的已同步？
- [ ] 函数内获取/释放的资源用了 `using`（或在同一作用域 `try/finally`）？owner 级注册
      仍走 `ResourceScope`，没有混用？没有在脚本顶层使用 `using`；用到
      `DisposableStack` 的测试/工具运行在 Node 24+？

## 8. 参考来源

### 8.1 所有权与清理模型

- [microsoft/vscode lifecycle.ts](https://github.com/microsoft/vscode/blob/main/src/vs/base/common/lifecycle.ts)：
  `IDisposable` + `DisposableStore` 的所有权模型；已销毁容器拒绝/立即释放后来注册者；
  `thenRegisterOrDispose` 是"await 后注册"的语义来源。
- [React: Synchronizing with Effects](https://react.dev/learn/synchronizing-with-effects)：
  setup 必须有对称 cleanup；StrictMode 双调用暴露缺失的 cleanup；不要用 ref 阻止 Effect。
- [React: Lifecycle of Reactive Effects](https://react.dev/learn/lifecycle-of-reactive-effects)：
  Effect 只有"开始同步/停止同步"两种动作，依赖变化先 cleanup 再 setup。
- [React: StrictMode](https://react.dev/reference/react/StrictMode)：开发模式额外执行一次
  Effect，用来发现缺失 cleanup；callback ref 的泄漏是真实例子。
- [Angular: Component Lifecycle](https://angular.dev/guide/components/lifecycle)：`ngOnDestroy`
  与 `DestroyRef` 把 setup/cleanup 放在一起；`destroyed` 用于异步逻辑守卫。
- [Angular: Unsubscribing with takeUntilDestroyed](https://angular.dev/ecosystem/rxjs-interop/take-until-destroyed)：
  在 acquisition 处声明终止条件，避免订阅泄漏。
- [Node: Events / setMaxListeners](https://nodejs.org/api/events.html#emittersetmaxlistenersn)：
  单事件超过 10 个监听器会告警；`removeAllListeners` 是坏实践，`removeListener` 必须传同一
  函数引用。
- [Zotero 7 for Developers](https://www.zotero.org/support/dev/zotero_7_for_developers)：
  `onMainWindowUnload` 必须移除窗口引用、取消定时器；禁用/卸载前必须在 `shutdown()` 移除
  全部功能；按 `pluginID` 注册的部分功能可自动清理。
- [Zotero 8 for Developers](https://www.zotero.org/support/dev/zotero_8_for_developers)：
  Zotero 8 基于 Firefox 140；显式资源管理自 Firefox 134 起可用，所以从 Zotero 8 起在
  支持范围内（采用边界见 §2.3）。
- [Zotero plugins.js（禁用/升级路径）](https://github.com/zotero/zotero/blob/main/chrome/content/zotero/xpcom/plugins.js#L1320-L1328)：
  禁用与安装覆盖只调 bootstrap `shutdown()`，不发窗口卸载钩子——§3.4 的源码依据。

### 8.2 Gecko / Firefox 泄漏机制与诊断

- [Firefox: Hunting Leaks](https://source.firefox.dev/docs/xpcom/huntingleaks.html)：最常见
  泄漏是所有权环；XPConnect wrapper 持有原生对象引用直到 JS 对象被回收。
- [Firefox: Reviewer Checklist（Resource leaks）](https://source.firefox.dev/docs/contributing/reviewer_checklist.html)：
  单例缓存、observer、队列 runnable、可关闭句柄四类资源泄漏的评审问题。
- [Firefox: Performance / Memory profiling](https://source.firefox.dev/docs/performance/index.html)：
  about:memory、GC/CC 日志、Bloatview 等手工诊断工具。
- [Firefox: Leak hunting strategies and tips](https://source.firefox.dev/docs/performance/memory/leak_hunting_strategies_and_tips.html)：
  泄漏定位的策略顺序（先缩小场景，再做快照/日志）。
- [MDN: Memory management](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Guide/Memory_management)：
  GC 是不可判定问题的近似；置空只在断掉最后引用链时有意义，不能当通用规则。
- [MDN: WeakMap](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/WeakMap)：
  key 只能是对象/非注册 symbol，不能枚举——字符串 key 的缓存必须显式淘汰。
- [MDN: addEventListener memory issues](https://developer.mozilla.org/en-US/docs/Web/API/EventTarget/addEventListener#memory_issues)：
  移除监听必须保存稳定的函数引用；这正是 `listen()` 存在的理由。

### 8.3 异步、取消与定时器

- [MDN: AbortSignal.timeout()](https://developer.mozilla.org/en-US/docs/Web/API/AbortSignal/timeout_static)：
  取消/超时的标准原语；AbortSignal 一次性，每个 owner 自建 controller。
- [DOM: aborting ongoing activities](https://dom.spec.whatwg.org/#aborting-ongoing-activities)：
  abort 后操作必须以 AbortError 结束且不再产生副作用。
- [Node: child process](https://nodejs.org/api/child_process.html#child_processexeccommand-options-callback)：
  `timeout` 默认 0（不超时）、`signal` 可 abort 子进程、`error.timedOut` 表示超时被杀。
- [Node: timers/promises](https://nodejs.org/api/timers.html#timerspromisessettimeoutdelay-value-options)：
  定时器接受 `AbortSignal`，取消时以 AbortError reject。
- [Node: stream.pipeline](https://nodejs.org/api/stream.html#streampipelinesource-transforms-destination-callback)：
  pipeline 的 abort 会 destroy 底层流；async generator source 必须处理 signal。
- [Node: stream.finished(..., { cleanup: true })](https://nodejs.org/api/stream.html#streamfinishedstream-options-callback)：
  结束时会清理 error/end/finish/close 等悬空监听。
- [Node: process.getActiveResourcesInfo()](https://nodejs.org/api/process.html#processgetactiveresourcesinfo)：
  返回仍让事件循环存活的资源类型，可用于测试内的 handle delta。
- [Node CLI: --trace-warnings](https://nodejs.org/api/cli.html#--trace-warnings)：配合监听器
  告警在 CI 里显形 10-listener 问题。
- [Sinon fake timers](https://sinonjs.org/concepts/fake-timers/use-fake-timers) 与
  [countTimers](https://sinonjs.org/concepts/fake-timers/count-timers)：断言 dispose 后无
  pending timer 的便宜方式（仓库暂未引入 sinon，可按需手写）。
- [Jest: --detectOpenHandles](https://jestjs.io/docs/cli#--detectopenhandles) 与
  [--forceExit](https://jestjs.io/docs/cli#--forceexit)：进程不退出/悬挂是资源未释放的
  诊断信号，不能用来掩盖。

### 8.4 显式资源管理（Zotero 8+ 运行时可用）

- [TC39 proposal-explicit-resource-management](https://github.com/tc39/proposal-explicit-resource-management)：
  `using`/`await using`/`DisposableStack` 的语义（逆序释放、SuppressedError）与动机。
- [V8: Explicit Resource Management](https://v8.dev/features/explicit-resource-management)：
  随 Chromium 134 发布；支持表当时列出 Firefox 134 起支持、Node.js 尚不可依赖。当前
  Node 24+ 已原生提供（本地 24.24 实测），见 §2.3 的测试基线说明。
- [MDN: using](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Statements/using)：
  块/函数作用域语义、不能用于脚本顶层、闭包逃逸后可能访问已释放资源。
- [MDN: DisposableStack](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/DisposableStack)：
  `use`/`adopt`/`defer`/`move`，栈本身可被 `using` 释放；适合函数内的动态资源集合。
- [TypeScript 5.2 公告](https://devblogs.microsoft.com/typescript/announcing-typescript-5-2/)：
  `using` 的语法/类型支持；运行时能力仍由引擎与构建目标决定。
- 采用边界、构建目标与 Node 测试限制见 §2.3；最低宿主版本上调时同步复核本节。

### 8.5 泄漏检测框架与工程化

- [Meta MemLab 介绍](https://meta.github.io/memlab/docs/intro/) 与
  [How MemLab works](https://meta.github.io/memlab/docs/how-memlab-works/)：A→B→A 三次堆
  快照差分 `(STP \ SBP) ∩ SFP` 的判定公式；"无淘汰缓存的模块级缓存"是典型泄漏。
- [Engineering at Meta: MemLab](https://engineering.fb.com/2022/09/12/open-source/memlab/)：
  泄漏很少在代码评审被发现；模块级缓存会拖住 Fiber 树与 detached DOM。
- [LeakCanary: How it works](https://square.github.io/leakcanary/fundamentals-how-leakcanary-works/)：
  便宜常驻的弱引用探针 + 失败时才堆转储；[getting started](https://square.github.io/leakcanary/getting_started/)
  强调 debug-only 自动检测。
- [LeakCanary: Leak detection in UI tests](https://square.github.io/leakcanary/ui-tests/)：
  `assertNoLeaks()` 在 CI 中做确定性泄漏断言，而不是依赖人工看内存。
- [Netflix: Node.js in Flames](https://netflixtechblog.com/node-js-in-flames-ddd073803aa4)：
  生产环境只能做周期采样与事故时快照对比，CI 应 gate 确定性生命周期不变式。
- [Node WeakRef](https://nodejs.org/api/globals.html#class-weakref)、
  [FinalizationRegistry](https://nodejs.org/api/globals.html#class-finalizationregistry)、
  [--expose-gc](https://nodejs.org/api/cli.html#--expose-gc)：
  GC 时机不可观测；`WeakRef` 可能永不返回 undefined，finalizer 可能不执行。
- [Node core gcUntil 修复](https://github.com/nodejs/node/commit/ca9f801332)（PR
  [#49053](https://github.com/nodejs/node/pull/49053)）：一次 `global.gc()` 不保证回收，
  GC 断言必须重试。
- [Zotero Notifier 泄漏探针](https://github.com/zotero/zotero/blob/main/chrome/content/zotero/xpcom/notifier.js#L116-L120)、
  [Prefs 泄漏探针](https://github.com/zotero/zotero/blob/main/chrome/content/zotero/xpcom/prefs.js#L577-L587)、
  [Utilities.Internal.isObjectLeakingWindow](https://github.com/zotero/zotero/blob/main/chrome/content/zotero/xpcom/utilities_internal.js#L2738-L2744)：
  宿主自带的便宜泄漏计数，§6 断言配方的依据。
- [Zotero tabsTest 的 Window teardown 用例](https://github.com/zotero/zotero/blob/main/test/tests/tabsTest.js#L1812-L1860)：
  基线→打开→关闭→等待窗口死透→断言泄漏列表的完整测试模式。
- [Zotero test/content/support.js](https://github.com/zotero/zotero/blob/main/test/content/support.js)：
  `waitForWindow`、`waitForCallback`、`waitForDOMEvent` 等进程内测试原语。
- [microsoft-ui-reactor lifecycle review prompt](https://github.com/microsoft/microsoft-ui-reactor/blob/main/tools/reviewer/prompts/lifecycle.md)：
  把"订阅未退订、mount/unmount 不对称、资源未释放"写成评审模式的做法。
