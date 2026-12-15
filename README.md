# 榕树 (Banyan)

简体中文 | [English](README.en-US.md)

[![CI](https://github.com/jiaojiaodubai/Banyan/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/jiaojiaodubai/Banyan/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/jiaojiaodubai/Banyan?include_prereleases&style=flat-square&label=release)](https://github.com/jiaojiaodubai/Banyan/releases)
[![License](https://img.shields.io/github/license/jiaojiaodubai/Banyan?style=flat-square)](LICENSE)
[![Downloads](https://img.shields.io/github/downloads/jiaojiaodubai/Banyan/total?style=flat-square)](https://github.com/jiaojiaodubai/Banyan/releases)
[![Zotero](https://img.shields.io/badge/Zotero-8%E2%80%9311-CC2936?style=flat-square&logo=zotero&logoColor=white)](https://www.zotero.org/)
[![Front ends](https://img.shields.io/badge/front--end-Word%20%7C%20WPS-2B579A?style=flat-square)](#安装字处理器前端)
[![Stars](https://img.shields.io/github/stars/jiaojiaodubai/Banyan?style=flat-square&logo=github)](https://github.com/jiaojiaodubai/Banyan/stargazers)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen?style=flat-square)](#贡献指南)
[![Using Zotero Plugin Template](https://img.shields.io/badge/Using-Zotero%20Plugin%20Template-blue?style=flat-square&logo=github)](https://github.com/windingwind/zotero-plugin-template)

## 目录

- [简介](#简介)
- [功能特性](#功能特性)
- [使用说明](#使用说明)
  - [安装插件](#安装插件)
  - [安装字处理器前端](#安装字处理器前端)
  - [写作工作流](#写作工作流)
  - [编写与安装样式](#编写与安装样式)
- [贡献指南](#贡献指南)
- [许可](#许可)

## 简介

榕树（Banyan）是一个用于 [Zotero](https://www.zotero.org/) 的引用后端插件：
**用 JavaScript 完全自定义你的引用样式**，并以本地 HTTP 服务向外部客户端
提供引用能力。

> **为什么叫“榕树”？**
> 南方的榕树会从枝干上垂下气生根，落地后扎根成新的树干，最终独木成林。
> 我们希望你论文里引用的文献，也像气生根一样，从论证的枝干自然“长”出、
> 稳稳扎根于坚实可靠的大地——每一处论据都清晰指向它的出处，让整棵“论文
> 之树”枝繁叶茂、有据可依。

## 功能特性

- **样式即代码**：每个样式是一个 JavaScript 文件（实现 `Style` 接口），
  标题转换、人名缩写、ibid 判断、日期/多语言处理等都由你说了算。
- **开箱即用**：内置若干预设样式，可在设置面板一键导入/管理；
  也内置样式编辑器，改写后实时预览。
- **“后端”定位**：插件本身是引用后端，通过本地 HTTP（默认端口 `23119`）
  向外部客户端服务；**“字处理器”** 是它的前端，不限于某一家产品。

## 使用说明

### 安装插件

1. 从 [Releases](https://github.com/jiaojiaodubai/Banyan/releases) 下载最新
   `banyan-*.xpi`（`.xpi` 为正式版；`-beta` 为预览版）。
2. 在 Zotero 中打开 **工具 → 附加组件 → 齿轮图标 → Install Add-on From File…**，
   选择下载的 `.xpi` 并重启 Zotero。
3. 在 **Zotero 设置 → 榕树** 中管理样式与加载项。

### 安装字处理器前端

插件负责“算”，字处理器负责“写”，两者通过本地 HTTP 通信。目前有两个前端实现，
未来可扩展到更多客户端：

| 前端                                                                    | 宿主程序             | 支持平台              | 主要功能                                                                                           |
| ----------------------------------------------------------------------- | -------------------- | --------------------- | -------------------------------------------------------------------------------------------------- |
| [Banyan for Word](https://github.com/jiaojiaodubai/Banyan-for-Word-VBA) | Microsoft Word 2016+ | Windows、macOS        | 插入/编辑引注、插入分隔符、插入/编辑书目、刷新、转换 Zotero 域、定稿、设置                         |
| [Banyan for WPS](https://github.com/jiaojiaodubai/Banyan-for-WPS)       | WPS 文字 2019+       | Windows、macOS、Linux | 插入/编辑引注、插入分隔符、插入/编辑书目、打开引注窗格、刷新、转换 Zotero 域、定稿、设置、暗色主题 |

首次安装须手动操作。榕树启动时会自动更新、修复已安装的官方前端，**覆盖本地修改**，包括同版本的修改。Word 以 `Banyan.dotm` 为官方模板名，WPS 以 `Banyan` 为加载项名，安装目录为 `Banyan_<版本号>`。

开发第三方前端时，请为 Word 模板另取文件名，为 WPS 加载项在 `manifest.xml` 中指定独立的 `<Name>`，并使用对应的注册名和目录名。请求时请使用自己的 [`X-Banyan-Client`](docs/integrations/LOCAL_API.md) 标识，首次访问受保护接口时由用户授权。

各前端与插件**绑定发布**，因此请在 **Zotero 设置 → 榕树 → 加载项** 中一键安装或卸载：

- **安装/卸载前请先退出宿主程序**（Word 或 WPS），完成后重新启动它即可生效。
- **使用时**请保持 Zotero 运行，并确认 Banyan 插件已启用。
- **首次使用**时，Word 可能会提示你启用宏。请先确认模板来自你安装的 Banyan 插件。

### 写作工作流

1. 在字处理器（如 Word/WPS）中把光标放到要插入引注的位置，点
   **插入引注**。
2. 选择样式与条目后自动插入；写作完成后用 **刷新** 更新编号，用
   **插入参考文献** 生成文献列表。
3. 转投期刊前用 **转换/定稿** 把 Banyan 域替换为普通文本（定稿会先备份）。

### 外部连接

在 **设置 → 榕树 → 外部连接** 查看授权。点击行尾的减号即可撤销，下次访问时 Zotero 会重新询问。已开始的请求会继续处理。

- 网站按来源（协议、主机和端口）授权。
- 本地程序按自报名称授权。`Banyan for Word VBA` 和 `Banyan for WPS` 始终允许，减号不可用。`Banyan for Agent` 和其他第三方程序首次连接时都要征得你的同意。

Banyan 无法核实本地程序身份，同名程序共享访问权限。只允许你主动连接且信任的网站或程序访问引文和条目数据。将文档条目加入文库时，仍需在 Zotero 的修复窗口中选择条目并点击“应用”。

### 编写与安装样式

Banyan 的样式是一个实现固定接口的 JavaScript 文件（接口说明与编写教程见
[Style Develop Tutorial](docs/Style%20Develop%20Tutorial.MD)）。**编写**与
**安装**是两个步骤：先按下面的方式写出样式文件，再照
[如何安装样式](#如何安装样式) 交给插件。针对不同背景的用户，我们设计了两种
编写方式：

**方式一：动手编写** —— 面向有 JavaScript 基础的用户。

1. 推荐使用插件内置编辑器：在 Zotero 菜单 **工具 → Banyan 样式编辑器** 打开。
   它是完整的编码环境，提供**类型提示、预设模板与代码片段、代码检查与格式化、
   输出预览**。点“保存”后样式即被插件索引，**无需再手动安装**。
   默认通过 **运行 → 检查代码** 手动运行 ESLint。若要在载入和编辑样式时自动检查，
   勾选 **运行 → 自动检查代码**。Banyan 会记住此设置。ESLint 在样式沙箱外运行，
   请先确认你信任 Zotero 数据目录下 `banyan/` 中的程序、配置和插件。
2. 也可以使用你习惯的编辑器：编写 `.js` 文件（仓库
   `docs/AI Style Workplace/typings` 中的类型声明可供补全与检查）。

**方式二：AI 辅助编写** —— 面向无编程基础的用户。

1. 下载本仓库的
   [`docs/AI Style Workplace`](docs/AI%20Style%20Workplace/Style%20AI%20Authoring%20Guidelines.MD)
   目录（内含类型声明与面向 AI Agent 的编写规范）。
   > 不知道如何下载？
   >
   > - **整仓下载（最简单）**：打开仓库首页
   >   [github.com/jiaojiaodubai/Banyan](https://github.com/jiaojiaodubai/Banyan)，点击绿色
   >   **Code** 按钮 → **Download ZIP**，下载整个仓库的压缩包并解压；进入其中的
   >   `docs/AI Style Workplace/` 文件夹即为所需内容，其余文件可忽略。
   > - **只下载该文件夹**：进入仓库的
   >   [`docs/AI Style Workplace`](https://github.com/jiaojiaodubai/Banyan/tree/main/docs/AI%20Style%20Workplace)
   >   目录页后，复制浏览器地址栏的网址，粘贴到
   >   [DownGit](https://minhaskamal.github.io/DownGit) 一类的“目录打包下载”网站，
   >   即可单独下载这个文件夹。
2. 将该目录设为 AI Agent（如 Claude Code、Codex、GitHub Copilot 等）的工作目录，
   并把手头的格式要求一并准备好：
   - 收稿方（期刊、学校等）通常会以**在线网页**，或 **`.pdf`、`.docx` 等办公文档**
     的形式给出引注与参考文献格式要求。
   - 若格式要求以**网页**形式提供，直接把网页链接发给 Agent 即可；
     若以 **`.pdf`/`.docx` 等文档**形式提供，则把文件放进上述工作目录，并在对话中
     告诉 Agent 文件所在位置，Agent 会结合文档与目录内的规范一起生成样式。
3. 向 Agent 描述你的格式要求（引注/参考文献样式、期刊或学校规范等），Agent
   会结合目录内的类型与规范生成 `.js` 样式。

#### 如何安装样式

以下三种方式任选其一；安装好的样式会被插件索引，并出现在“选择样式”对话框中：

- **内置编辑器保存（无需手动安装）**：在样式编辑器里点“保存”，文件会直接写入
  插件样式目录并立即可用。
- **样式管理器导入**：**Zotero 设置 → 榕树 → 样式管理器 → 导入样式**，选择
  `.js` 文件；“选择样式”对话框里的 **导入** 按钮作用相同。样式 ID 重复时会
  提示覆盖。
- **手动复制文件**：把 `.js` 复制到 Zotero 数据目录下的 `banyan/` 文件夹
  （定位方式：**Zotero 设置 → 高级 → 文件与文件夹 → 显示数据目录**；其中的
  `banyan/` 即插件样式目录，插件首次运行后自动创建）。样式以文件内的
  `INFO.id` 索引，文件名不影响识别。

## 贡献指南

开发、测试与发布流程见 [贡献指南](docs/CONTRIBUTING.md)。按任务查找文档见
[文档导航](docs/README.md)。

- [Git 与 CI](docs/maintenance/GIT.md)：钩子、历史重写与逐 SHA 验证
- [发布流程](docs/maintenance/RELEASE.md)：版本、标签、子模块与发布资产
- [开发原则与工作流](docs/DEVELOPMENT_PRINCIPLES.md)：提交、历史与发布边界
- [本地集成开发指南](docs/integrations/LOCAL_API.md)：本地接口、鉴权与请求格式

尾注上下文（`noteType`）等宿主侧契约以工具链的
[宿主集成契约](https://github.com/jiaojiaodubai/banyan-toolchain/blob/main/packages/core/dev/hostIntegration.md)
为准。

## 许可

本项目由
[zotero-plugin-template](https://github.com/windingwind/zotero-plugin-template)
派生，按其要求继承 GNU AGPL 许可；本仓库代码以
[AGPL-3.0-or-later](LICENSE) 授权，不附带任何担保。
