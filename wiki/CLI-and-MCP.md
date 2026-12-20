# 通过 CLI、HTTP 或 MCP 检索

如果已经按[快速开始](https://github.com/guziqian0908/Edk2Agent/wiki/Quick-Start)启动了 Python 服务，直接使用 HTTP 或 MCP 即可。CLI 的 `daemon` 子命令管理另一套默认目录。不要仅凭 CLI 状态判断示例库有没有启动。

## 直接查 HTTP

```sh
curl "http://127.0.0.1:18765/health"
curl "http://127.0.0.1:18765/search?query=FixedPcd&source=tianocore-docs&top_k=3"
```

`GET /search` 使用查询参数，`POST /search` 接受 JSON 请求体。`query` 填具体术语或问题，`source` 默认 `all`，`top_k` 默认 5、上限 30。`dedup=false` 允许同一文件返回多个片段。先检查文件路径、章节和正文，再决定是否缩小[数据源范围](https://github.com/guziqian0908/Edk2Agent/wiki/Knowledge-Base)。

## 接入 OpenCode

将下面的 `edk2-kb` 项合并到 OpenCode 配置的 `mcp` 对象，保留已有服务。示例假定客户端与知识库在同一台机器上。若使用动态端口，先查知识库根目录的 `daemon.json`，再替换示例端口。

```json
{
  "mcp": {
    "edk2-kb": {
      "type": "remote",
      "url": "http://127.0.0.1:18765/mcp",
      "oauth": false,
      "enabled": true,
      "timeout": 30000
    }
  }
}
```

在客户端确认能列出以下工具。`/mcp` 需要 MCP 客户端，浏览器检查连通性请访问 `/health`。

| 工具 | 如何使用 |
| --- | --- |
| `get_kb_status` | 确认连接和索引状态 |
| `search_kb` | 参数示例 `{"query":"FixedPcd","source":"tianocore-docs","top_k":5}`。MCP 上限为 20 |
| `get_kb_citation_guide` | 获取引用格式建议 |

可以让助手执行这个任务：

> 使用 search_kb 查找 INF 规范中 FixedPcd 的限制。列出支持结论的文件和章节。若只找到目录，请说明还缺哪段原文。

## 使用 CLI 管理默认库

源码入口为 `node bin/edk2-opencode.js`，npm 命令名为 `edk2-opencode`。仓库声明 Node.js ≥ 18。先检查帮助和状态，再决定是否初始化或启动服务。

```sh
node bin/edk2-opencode.js --help
node bin/edk2-opencode.js --status
node bin/edk2-opencode.js daemon status
```

| 子命令 | 适用场景 |
| --- | --- |
| `login`、`logout` | 管理 CLI 的 GitHub 登录。避免在共享终端、命令历史或日志中留下令牌 |
| `--init-edk2-wiki`、`--init-edk2-wiki --update` | 已登录后初始化或更新默认库，涉及联网和依赖下载 |
| `daemon start`、`daemon logs`、`daemon restart`、`daemon stop` | 管理 CLI 启动的服务 |
| `--search "FixedPcd"` | 使用默认库检索 |
| `eval-query "FixedPcd"` | 针对一条查询对比检索结果 |

CLI 优先使用已有的 `~/.edk2-opencode/kb`，否则可能使用项目内的 `edk2-kb`。Web 的 `KB_DATA_DIR` 仅用于 Web 侧选库。查看[目录解析代码](https://github.com/guziqian0908/Edk2Agent/blob/main/lib/daemon.js)和 [CLI 入口](https://github.com/guziqian0908/Edk2Agent/blob/main/bin/edk2-opencode.js)。

[返回首页](https://github.com/guziqian0908/Edk2Agent/wiki) · [Web 问答](https://github.com/guziqian0908/Edk2Agent/wiki/Web-QA) · [排错](https://github.com/guziqian0908/Edk2Agent/wiki/Troubleshooting)
