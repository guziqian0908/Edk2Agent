# 在浏览器中提问

先确认 [知识库服务](https://github.com/guziqian0908/Edk2Agent/wiki/Quick-Start)能返回原文。Web 还需要 Node.js 和一个支持 OpenAI 兼容对话接口的模型服务。只做全文检索时可以直接使用 [HTTP 接口](https://github.com/guziqian0908/Edk2Agent/wiki/CLI-and-MCP)。

## 1. 连接模型

在项目根目录执行下面的命令。已有 `web/.env` 时保留原文件。

```powershell
if (-not (Test-Path web/.env)) { Copy-Item web/.env.example web/.env }
```

编辑 `web/.env`，填写三项。以下示例仅适用于已经启动、允许任意非空密钥的本地服务。地址和模型名要与实际部署一致。

```dotenv
LLM_BASE_URL=http://127.0.0.1:19441/v1
LLM_MODEL=your-served-model
LLM_API_KEY=local
```

- 地址填写基础路径，不要追加 `/chat/completions`。需要认证的端点必须使用有效密钥。不要提交 `.env` 或分享含密钥的截图。
- 进程环境变量优先于 `.env`。改动后重启 Node 进程。
- 使用外部模型时，问题、对话历史、检索原文及待核验的回答可能传给服务提供方。先确认资料可外发。

## 2. 启动和检查

保持 Python 服务运行，在项目根目录另开终端。以下设置将 Web 限制在本机，并关闭示例库不需要的重排和语义缓存。

```powershell
$env:HOST = "127.0.0.1"
$env:PORT = "18080"
$env:KB_DATA_DIR = (Resolve-Path ../edk2-demo).Path
$env:ENABLE_RERANK = "false"
$env:SEMANTIC_CACHE = "false"
node web/server.js
```

Linux / macOS 可运行：

```sh
HOST=127.0.0.1 PORT=18080 KB_DATA_DIR="$PWD/../edk2-demo" ENABLE_RERANK=false SEMANTIC_CACHE=false node web/server.js
```

打开 [服务状态](http://127.0.0.1:18080/api/status)。依次检查 `web_ready`、`daemon_health.ready` 和 `llm_configured`。最后一项只检查三项配置是否齐全。要验证模型确实可用，请在[问答页面](http://127.0.0.1:18080/)提问“INF 中的 FixedPcd 有哪些限制？请引用原文。”并检查最终结果。

## 3. 正确处理流式响应

`POST /api/ask` 接受 JSON，返回 `text/event-stream`。示例使用 POSIX shell。`fresh=true` 跳过整答缓存回放。

```sh
curl -N http://127.0.0.1:18080/api/ask -H 'Content-Type: application/json' \
  -d '{"question":"INF 中的 FixedPcd 有哪些限制？","fresh":true}'
```

| 收到的事件 | 客户端应做什么 |
| --- | --- |
| `phase`、`compiled_wiki` | 显示进度或术语消歧，不拼入正文 |
| `results` | 用最新的 `results` 数组替换证据列表 |
| `delta` | 追加 `text`。`verified=true` 仅标记有依据的首段 |
| `answer_revision` | **用 `answer` 覆盖全文，即使它是空字符串**。证据发生变化时，首段可能被撤回 |
| `citation_warn`、`faithfulness_warn` | 展示告警，保留与原文核对的入口 |
| `done` | 保存最终回答和证据。若有 `quality`，检查 `status` 与 `leadRetained` |
| `error` | 报告失败，不要无限等待 `done` 或将已有片段当成完整回答 |

## 4. 判断能否采用回答

普通问题可以逐步展示草稿。对于部分涉及 PCD 语法、数值或 API 条件的高风险问题，服务可先发送带引用的首段，生成稿仍需等核验结束。

- `checked` 表示通过本轮模型核验，`local` 表示只做了本地检查。两者都不能替代规范原文或目标平台构建。
- `flagged`、`incomplete`、`unavailable` 分别提示存在疑点、可能遗漏、核验未完成。
- `guarded` 只返回有依据的部分，`blocked` 表示拦截后没有可用替代答案，`no_evidence` 表示在生成前发现缺少所需证据。可补充对应资料，或把问题拆到具体文件和版本。

[Web 参数表](https://github.com/guziqian0908/Edk2Agent/blob/main/web/README.md) · [核验代码](https://github.com/guziqian0908/Edk2Agent/blob/main/web/answer-guard.js) · [故障排查](https://github.com/guziqian0908/Edk2Agent/wiki/Troubleshooting)
