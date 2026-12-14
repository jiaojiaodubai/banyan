# Banyan 文档导航

本页按任务列出文档入口。规则与命令以各文档为准。

## 样式作者

- [样式开发入门](Style%20Develop%20Tutorial.MD)：接口、输入输出、Unit 工具与完整
  模板。
- [AI Style 编写说明](AI%20Style%20Workplace/Style%20AI%20Authoring%20Guidelines.MD)：
  AI 工作区的沙箱约束、数据视图与示例，同目录附 `typings/` 类型声明。
- 查看[样式类型声明](../typings/)与[工具链版本](../toolchain.lock.json)。

## 集成

- [本地集成开发指南](integrations/LOCAL_API.md)：本地 HTTP 路由、请求头、CORS、
  鉴权、错误语义与传输限制。
- 字处理器前端子模块的装配与发布门禁见 [发布流程](maintenance/RELEASE.md)。

## 插件维护

- [贡献指南](CONTRIBUTING.md)：开发环境、代码归属与测试。
- [编码约定](CODING_CONVENTIONS.md)：文件与日志、类型与宿主 API、界面文案、
  lint 与生成文件。
- [宿主义务与验证映射](HOST_OBLIGATIONS.md)：职责边界、沙箱能力、条目准备与
  真实宿主验收。
- [资源生命周期与内存泄漏防治](RESOURCE_LIFECYCLE.md)：所有权契约、清理边界、
  泄漏场景与断言配方。
- [Git 与 CI](maintenance/GIT.md)：钩子、历史重写、CI 检查范围与逐 SHA 验证。
- [AGENTS.md 维护规范](AGENTS_MAINTENANCE.md)：入口文件的内容约束、变更流程与
  审计。
- [复盘与决策模板](templates/INCIDENT-REVIEW.md)：事故复盘与架构决策记录。

## 发布与约束

- [发布流程](maintenance/RELEASE.md)：版本号、标签、子模块与发布资产验证。
- [开发原则与工作流](DEVELOPMENT_PRINCIPLES.md)：决策、提交、历史与发布边界、
  完成定义。
- [AGENTS.md](../AGENTS.md)：每次任务必须遵守的硬约束与任务路由。
