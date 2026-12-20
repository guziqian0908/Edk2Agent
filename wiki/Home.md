# Edk2Agent 使用手册

第一次使用，建议先[用 INF 规范跑通检索](https://github.com/guziqian0908/Edk2Agent/wiki/Quick-Start)。能搜到 `FixedPcd` 的原文后，再决定是接入编程助手，还是用浏览器提问。只查规范无需配置大模型。

| 入口 | 解决的问题 |
| --- | --- |
| [快速开始](https://github.com/guziqian0908/Edk2Agent/wiki/Quick-Start) | 搭建 INF 示例库，检查第一次检索 |
| [知识库与索引](https://github.com/guziqian0908/Edk2Agent/wiki/Knowledge-Base) | 添加规范，理解目录和更新方式 |
| [CLI 与 MCP](https://github.com/guziqian0908/Edk2Agent/wiki/CLI-and-MCP) | 接入 OpenCode，调用本地工具 |
| [Web 问答](https://github.com/guziqian0908/Edk2Agent/wiki/Web-QA) | 配置模型，处理流式修订和拒答 |
| [评测与回归](https://github.com/guziqian0908/Edk2Agent/wiki/Evaluation) | 对照第六、七阶段，复现测试 |
| [常见问题](https://github.com/guziqian0908/Edk2Agent/wiki/Troubleshooting) | 按症状检查端口、索引和引用 |

## 一次提问经过哪些步骤

```mermaid
flowchart TD
    A[规范与源码] --> B[分段和索引]
    B --> C[本地知识库服务]
    D[命令行或 MCP 客户端] --> C
    E[浏览器] --> F[Web 问答服务]
    F -->|检索| C
    C -->|带来源的段落| F
    F --> G[模型生成与引用核验]
    G -->|正文、修订或拒答| E
```

例如提问“动态 PCD 的初始值在哪里定义，运行时能否改动？”时，需要分别找到平台配置和运行时行为的依据。只有 INF 示例库时，可以查声明语法，但缺少支撑完整结论的资料。先看结果中的文件和章节，再核对回答的每一项主张。

## 三种 Wiki 各有什么用

- **本手册**介绍项目使用方式，源文件在 [wiki/](https://github.com/guziqian0908/Edk2Agent/tree/main/wiki)。修改时先提交仓库 PR，合并后同步同名页面到 GitHub Wiki。
- **TianoCore Wiki** 是可导入的上游资料，检索源标识为 `tianocore-wiki`。
- **[编译 Wiki](https://github.com/guziqian0908/Edk2Agent/tree/main/edk2-kb/compiled-wiki)** 帮助区分易混术语。导读不占检索名额，回答仍需引用实际原文。

## 延伸阅读

[项目 README](https://github.com/guziqian0908/Edk2Agent#readme) · [Web 参数与检索策略](https://github.com/guziqian0908/Edk2Agent/blob/main/web/README.md) · [评测代码](https://github.com/guziqian0908/Edk2Agent/tree/main/edk2-kb/eval) · [反馈问题](https://github.com/guziqian0908/Edk2Agent/issues)

需要查早期架构演变、种子页维护、监控或排序训练时，可查阅[改版前的长版手册](https://github.com/guziqian0908/Edk2Agent/blob/62ae86a71e6a43a1ab8b168bf3e47372c602e4fa/wiki/Home.md)。其中的版本、安装方式和评测数据仅作历史参考。
