# Banyan 本地集成开发指南

面向：本地集成插件开发者（例如文字处理器、AI 辅助工具）。Banyan 通过本地 HTTP 服务与外部进程交互，不需要公网网络。

## 通用说明

- 路由前缀：所有 Banyan 接口均注册在 `/banyan/*`。
- 方法与编码：各路由均为 `POST`，请求体 `application/json`；响应为 JSON。
- 响应格式：`{ ok: true, data }` 或 `{ ok: false, error: { code, message } }`。取消对话框等预期行为也返回 200，但 `ok: false`、`code: "cancelled"`。
- 状态码：通常为 `200`（成功或业务级取消）、`400`（参数/内容类型错误）、`403`（鉴权失败）、`413`（请求体过大）、`429`（速率限制）、`500`（内部异常）。
- 端口说明：端口由 Zotero HTTP Server 统一管理，不再由 Banyan 插件首选项单独配置。
- 数据契约：详见 `typings/server.d.ts` 与 `typings/style.d.ts`。

## 请求头（Headers）

所有请求均需携带以下 HTTP 头：

| 头名称                   | 必须              | 说明                                                                                                      |
| ------------------------ | ----------------- | --------------------------------------------------------------------------------------------------------- |
| `Content-Type`           | 是                | 固定为 `application/json`。                                                                               |
| `Zotero-Allowed-Request` | 是（除 `/hello`） | 固定为 `1`。确保浏览器请求必须经过 CORS 预检，也是原生客户端协议标记。                                    |
| `X-Banyan-Client`        | 是（除 `/hello`） | 客户端名称，使用 1–80 个 ASCII 字母、数字、空格或 `_`、`.`、`:`、`@`、`/`、`-`。 |

## CORS 与预检（Preflight）

Banyan 已为所有端点启用 CORS 支持。服务端响应会自动附加以下头：

- `Access-Control-Allow-Origin`：回显请求的 `Origin`。
- `Access-Control-Allow-Methods`：`POST, OPTIONS`。
- `Access-Control-Allow-Headers`：`Content-Type, Zotero-Allowed-Request, X-Banyan-Client`。
- `Access-Control-Max-Age`：`600`（10 分钟）。
- `Vary`：`Origin`。

浏览器客户端跨域请求时，浏览器会自动发送 `OPTIONS` 预检请求，Banyan 已正确处理，无需额外配置。

## 鉴权流程

除 `/banyan/hello` 为公开端点外，所有端点均需鉴权。鉴权按以下优先级进行：

1. **速率限制**：按 `Origin + Path` 或内置客户端名 `+ Path` 计数，每 10 秒窗口最多 80 次请求。超限返回 `429`。内置 WPS 离线页面（见下条）使用独立的 `client:Banyan for WPS` 桶，不与匿名 `origin:file://` 桶共享。未在速率限制白名单内的 `X-Banyan-Client` 值共享同一个桶（`client:anonymous`），因此自定义客户端名不会获得独立的配额。
2. **公共 Header 检查**：必须同时提供 `Zotero-Allowed-Request: 1` 和非空 `X-Banyan-Client`，否则返回 `403`。
3. **内置 WPS 离线页面**：WPS 加载项从本机 `file://` 页面运行，请求带 `Origin: file://`（WPS 的 Chromium/CEF 不按标准浏览器的方式将其序列化为 `null`）。当 `Origin` 为 `file://` 且原始 `X-Banyan-Client` 精确等于 `Banyan for WPS` 时，按内置本地客户端放行；不写入 `serverTrustedOrigins`。其他客户端即使带 `Origin: file://` 仍按不可配对来源返回 `403`。普通网页无法伪造浏览器控制的 `Origin: file://`，沙箱文档/标准本地文件的 `Origin: null` 仍被拒绝。
4. **无 `Origin` 的本地程序**按 `X-Banyan-Client` 去除首尾空白后的名称区分大小写。名称非法或过长时返回 `403`。仅 `Banyan for Word VBA` 和 `Banyan for WPS` 始终放行。`Banyan for Agent` 与其他第三方程序都需用户授权。名称由程序自报，无法证明进程身份，同名程序共享权限。
5. **带 `Origin` 的请求**只按完整的 HTTP(S) 来源（协议、主机和端口）授权，即使使用内置客户端名称也一样。空值、`null`、`file://`（除上述内置 WPS 离线页面外）或无法配对的来源返回 `403`。已授权的来源再次访问时会更新最后访问时间。

首次访问时 Zotero 询问用户。同意后放行，网站来源写入 `serverTrustedOrigins`，第三方本地名称写入 `serverTrustedNativeClients`。拒绝时返回 `403`，60 秒内同一来源或本地名称不会重复弹窗。两类授权相互独立。

在 **设置 → 榕树 → 外部连接** 点击行尾的减号会立即移除对应的首选项记录，下次访问需重新授权，已开始的请求不受影响。两条内置连接的减号始终禁用。

集成应优先连接 Zotero HTTP Server 的标准端口 `23119`；仅在连接层失败时，回退到调试构建端口 `23124`。收到 HTTP 响应后不得因状态码或业务错误重放请求。需要使用其他端口时，应由客户端自身提供显式设置，不再通过共享临时文件发现端口或令牌。

## 快速示例

以下示例用于具有正常 HTTP(S) Origin 的浏览器集成。首次请求会触发 Zotero 的 Origin 授权提示。无 Origin 的第三方集成请使用自己稳定且独有的客户端名。

```ts
async function addOrEditCitation(base: string) {
  const payload = {
    style: { id: "your-style-id", title: "Your Style" },
    source: {
      citationType: "in-text",
      cites: [
        {
          item: {
            // Host-encoded opaque handle; Zotero's numeric itemID as a string.
            id: "1",
            // Zotero-private durable reference; other hosts use their own
            // namespaced extension key.
            "z:uri": "http://zotero.org/users/123/items/ABCD1234",
          },
        },
      ],
      uncited: [],
    },
  };

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "Zotero-Allowed-Request": "1",
    "X-Banyan-Client": "YourIntegrationName/1.0",
  };

  const res = await fetch(`${base}/banyan/citation`, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });

  const body = await res.json();
  if (!body.ok) {
    if (body.error?.code === "cancelled") {
      return;
    }
    throw new Error(body.error?.message || "Unknown error");
  }
  return body.data;
}
```

## 路由一览

- `/banyan/hello`：健康检查。
- `/banyan/showInLibrary`：在 Zotero 主界面定位条目。请求体：`{ uri: string }`。
- `/banyan/style`：弹出样式选择对话框。请求体：`(StyleIdentifier & { documentId: string }) | { documentId: string }`。
- `/banyan/style/list`：返回已加载的样式列表，不打开 GUI。请求体：无；响应体：`StyleSummary[]`，每项另带 `optionParams`（`STYLE_OPTIONS` 的可序列化声明，含 `id`、`kind`、`label`、`defaultValue`、`states`、`presets` 等；运行期回调以 `has*` 标志表示）。
- `/banyan/citation`：弹出引注对话框。请求体：`CitationRequestData`。
- `/banyan/bibliography`：弹出参考文献行编辑对话框。请求体：`BibliographyRequestData`。
- `/banyan/refresh`：基于样式重新生成 citations 与 bibliography。请求体：`{ documentId, style, contexts, syncItems }`。`syncItems` 未显式设为 `false` 时，Banyan 会尝试从 Zotero 同步并回填完整条目数据；设为 `false` 时直接使用 `contexts` 中已有的 item 数据。
- `/banyan/convert`：将 Word 域代码转换为 Banyan 引用格式。请求体：`{ documentId, citationType, fields }`。`citationType` 为 `"intext-citation"` 或 `"note-citation"`，`fields` 为 `{ fieldId, fieldCode }[]`。
- `/banyan/progress`：控制进度条窗口。请求体：`{ action: "open" | "close", reason?: string }`。

- `/banyan/document-items` 接收 `{ documentId, contexts }`，只读检查文档中不可访问的条目，按 URI 去重。
- `/banyan/document-items/repair` 接收相同参数，在 Zotero 中打开修复窗口。取消或关闭返回 `data: null`，应用后返回 `{ imported, failed, documentOnly }`。前端按 `imported` 中的 `oldUri` 与 `newUri` 重新链接引用，记录 `documentOnly` 中保留在文档的 URI，并逐条报告 `failed`，不把失败项标为已处理。

刷新只返回警告并继续使用文档缓存，不等待修复。请从单独的用户操作发起修复，给用户留出选择时间。Zotero 仅对窗口中明确选择「加入我的文库」并应用的条目执行新建或恢复。网站配对和客户端参数均不能替代本次选择。窗口已打开时返回 409，修复请求超时后先重新检查文档，切勿自动重放。

## 错误语义与处理建议

- `ok: false, code: "cancelled"`：用户主动取消，业务可选择静默处理。
- `ok: false, code: "invalid_params"`：请求参数非法，先修正参数再重试。
- `ok: false, code: "dialog_open_failed" | "internal_error"`：Banyan 内部异常，建议提示用户并允许重试。
- 网络层异常（连接失败、超时）不属于协议范畴，客户端应自行重试或提示。

## 传输与超时

- 默认无流式数据，建议客户端设置 30–60 秒请求超时，超时后提示用户重试。
- 请求体上限按来源分级，`Content-Length` 超过则返回 `413`（在读取请求体之前判定）：
  - 已授权的网站、已授权的本地程序、两条内置连接与内置 WPS 离线页面（`Origin: file://` + 精确 `Banyan for WPS`）：**20 MiB**；
  - 其他所有来源（未信任的 Origin、非内置客户端带 `Origin: file://`、未知客户端名、缺少 `Zotero-Allowed-Request`）：
    **256 KiB**。超过这个体积的首次请求会直接收到 `413`，不会弹出配对提示，所以集成方
    应先在较小请求上完成配对，再发送大体积请求。
- 服务端仍会完整缓冲并解析被接受的请求体，客户端应自行把单次请求控制在必要的最小体积。
