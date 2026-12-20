# 按症状排查

从底层往上检查。下面的端口对应[快速开始](https://github.com/guziqian0908/Edk2Agent/wiki/Quick-Start)，如果使用 CLI 动态启动，请以实际的 `daemon.json` 为准。

| 症状 | 先查什么 | 下一步 |
| --- | --- | --- |
| 浏览器连不上 `18765` | Python 服务窗口是否仍在运行，端口是否被占用 | 先访问 [/health](http://127.0.0.1:18765/health)。改用其他端口时同步更新客户端 |
| `ready=false` 或片段数为 0 | `data/fts_index.db` 是否存在 | 检查 [目录层级](https://github.com/guziqian0908/Edk2Agent/wiki/Knowledge-Base)。`--data-dir` 应指向 `data/` 的父目录 |
| `chroma_available=false` | 是否使用了 `--skip-index` | 纯文本库可正常检索。检查 `fts_available`，并用具体标识符试查 |
| MCP 连接失败但 HTTP 正常 | 客户端 URL 和工具列表 | 地址以 `/mcp` 结尾，先调用 `get_kb_status`。远端客户端里的 `127.0.0.1` 指向客户端本机 |
| Web 页面能打开但找不到知识库 | [/api/status](http://127.0.0.1:18080/api/status) 的 `daemon_health` | `/healthz` 只检查 Web 进程。确认 `KB_DATA_DIR` 与 Python 根目录一致，重启 Web |
| `LLM not configured` | `llm_configured` 及三个 `LLM_*` 变量 | 依照[模型配置](https://github.com/guziqian0908/Edk2Agent/wiki/Web-QA)填写并重启。只查文档用 [/search](http://127.0.0.1:18765/search?query=FixedPcd) |
| 模型已配置但请求报错 | 地址、模型名、认证、服务状态 | 检查基础地址有无重复的 `/chat/completions`，再核对模型服务日志 |
| 命中目录却没找到条件或示例 | 源文件、版本、章节是否正确 | 缩小 `source`，试用 `dedup=false`。INF 示例库不含 DSC、DEC 或 UEFI 正文 |
| 内容只显示一部分，或首段消失 | `answer_revision` 和 `done.quality` | 允许清空正文，区分补充证据后的修订和高风险拦截。不要回填旧草稿 |
| 更新后仍见旧回答 | 实际索引目录、`from_cache` | 重启两个服务，再以 `fresh=true` 重新提问 |

## 反馈问题

在 [Issues](https://github.com/guziqian0908/Edk2Agent/issues) 附上复现问题、预期文件与章节、实际命中的路径、使用的提交版本和运行环境。问答问题请再提供去敏后的最终回答、相关引用及 `quality.status`。请删去密钥、私有代码、内部地址和本机用户名。

[返回首页](https://github.com/guziqian0908/Edk2Agent/wiki) · [查看评测限制](https://github.com/guziqian0908/Edk2Agent/wiki/Evaluation)
