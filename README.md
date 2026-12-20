# Edk2Agent

在本机检索 EDK II 和 UEFI 规范，定位到文件与章节。可以通过 MCP 把原文交给 OpenCode，也可以在 Web 页面里用大模型生成带引用的回答。

[快速开始](https://github.com/guziqian0908/Edk2Agent/wiki/Quick-Start) · [知识库](https://github.com/guziqian0908/Edk2Agent/wiki/Knowledge-Base) · [CLI 与 MCP](https://github.com/guziqian0908/Edk2Agent/wiki/CLI-and-MCP) · [Web 问答](https://github.com/guziqian0908/Edk2Agent/wiki/Web-QA) · [评测](https://github.com/guziqian0908/Edk2Agent/wiki/Evaluation) · [排错](https://github.com/guziqian0908/Edk2Agent/wiki/Troubleshooting)

| 你想做什么 | 从哪里开始 |
| --- | --- |
| 查 `FixedPcd` 在 INF 里的写法 | 用下面的示例库查 `FixedPcd`，打开 `3.8 PCD Sections` 核对语法和限制 |
| 让编程助手查规范 | 将 `http://127.0.0.1:18765/mcp` 配给客户端，调用 `search_kb` |
| 比较 `LocateProtocol`、`LocateHandleBuffer` 和 `OpenProtocol` | 先导入 UEFI 规范，再用 Web 问答逐项核对接口、场景和依据 |
| 检查检索或回答改动的影响 | 运行[离线检索对比和端到端评测](edk2-kb/eval/PHASE7.md) |

## 跑通第一次检索

以下是 Windows PowerShell 源码流程，需要 Git 和 Python。初次下载需要联网，建库后可在本地查询，无需 API Key、GPU 或向量模型。[Linux / macOS 命令与已有知识库接入](https://github.com/guziqian0908/Edk2Agent/wiki/Quick-Start)

使用全新的 `../edk2-demo` 目录。初始化会同步其中的规范仓库并重建处理结果，请勿指向自己的开发副本。已有项目源码时，在仓库根目录从第三条命令开始。

```powershell
git clone https://github.com/guziqian0908/Edk2Agent.git
cd Edk2Agent
git clone --depth 1 https://github.com/tianocore-docs/edk2-InfSpecification.git ../edk2-demo/data/tianocore-docs/repos/edk2-InfSpecification

python -m venv ../edk2-demo/venv
$py = "../edk2-demo/venv/Scripts/python.exe"
& $py -m pip install "fastmcp>=2.14,<3" uvicorn requests beautifulsoup4 tqdm
$env:EDK2_KB_DATA = (Resolve-Path ../edk2-demo/data).Path
& $py edk2-kb/fetchers/init_kb.py --skip-wiki --skip-index
& $py edk2-kb/mcp_server.py --data-dir ../edk2-demo --port 18765
```

保持服务运行，在浏览器打开 [健康检查](http://127.0.0.1:18765/health)，确认 `ready` 和 `fts_available` 为 `true`。再打开 [FixedPcd 检索结果](http://127.0.0.1:18765/search?query=FixedPcd&top_k=3)，或在另一个 PowerShell 窗口运行：

```powershell
Invoke-RestMethod 'http://127.0.0.1:18765/search?query=FixedPcd&top_k=3' | ConvertTo-Json -Depth 8
```

这个示例只导入 INF 规范。`--skip-index` 跳过向量索引，仍构建 SQLite FTS5 和符号索引。要跨 INF、DEC、DSC 核对 PCD，请先[扩充数据源](https://github.com/guziqian0908/Edk2Agent/wiki/Knowledge-Base)。

## 选择使用方式

- **命令行和 MCP** · 手动启动的服务可直接接入 [MCP 客户端](https://github.com/guziqian0908/Edk2Agent/wiki/CLI-and-MCP)。`node bin/edk2-opencode.js --help` 查看 CLI 管理的默认知识库和命令。两种启动方式可能使用不同目录。
- **Web 问答** · 使用源码中的 [web/](web/README.md)，配置模型地址、模型名和密钥。若使用远程模型，问题、对话上下文及检索片段可能发往该服务。Web 默认监听所有网卡，个人使用请设置 `HOST=127.0.0.1`。
- **开发工作流** · 仓库还提供 [OVMF 构建](.opencode/skills/ovmf-build/SKILL.md)和 [EDK II PR 流程](.opencode/skills/edk2-pr-workflow/SKILL.md)两份 OpenCode 技能。

## 检索与回答表现

[第七阶段实测](edk2-kb/eval/PHASE7.md)使用同一份 37,322 片段索引。检索比较 171 道文档定位题，问答比较 24 道开发题。下表中的时间包含检索、生成和在线核验，不含离线评分。

| 指标 | 第六阶段 | 第七阶段 |
| --- | ---: | ---: |
| 全库检索 Hit@5 | 131/171 (76.61%) | 151/171 (88.30%) |
| 其中人工题 Hit@5 | 31/56 | 40/56 |
| 首个非空正文 P95 | 31.341 s | 10.808 s |
| 完整响应 P95 | 39.903 s | 42.275 s |
| 未通过原质量门槛 | 12/24 | 14/24 |

**两轮均未通过整体质量门槛。** 第七阶段有 6 道高风险题只保留了部分回答。引用编号可解析也可能出现原文不支持断言的情况。涉及 PCD 示例、接口条件或启动时序时，请打开引用原文复核。[独立评分、样本限制与复现步骤](https://github.com/guziqian0908/Edk2Agent/wiki/Evaluation)

## 参与开发

[检索服务](edk2-kb/mcp_server.py) · [数据导入](edk2-kb/fetchers) · [Web 服务](web/server.js) · [回答核验](web/answer-quality.js) · [评测工具](edk2-kb/eval) · [Wiki 源文件](wiki)

请按 [AGENTS.md](AGENTS.md) 的提交约定使用带签署的提交和 PR。npm 包名为 `edk2-opencode`，当前源码的 Web 目录不在包内。许可证见 [package.json](package.json) 中的 MIT 声明。
