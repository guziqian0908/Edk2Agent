# Edk2Agent Web 问答服务

轻量型局域网问答网页：客户通过浏览器输入 EDK2 / UEFI 问题，服务自动检索本地知识库，并（可选）调用 LLM 生成整理好的回答，返回网页展示。

## 架构

```
客户浏览器（局域网任意机器）
   │ http://<服务器IP>:8080
   ▼
web/server.js（Node HTTP 服务，固定端口 8080）
   ├─ ① POST /api/ask → 转发 daemon /search 检索知识库（Top5 + 置信度 + citation）
   ├─ ② 调 LLM API（OpenAI 兼容）→ 基于检索结果生成回答
   └─ ③ 返回 LLM 回答 + 检索列表到网页
   ▼
daemon（edk2-kb/mcp_server.py，检索服务）
   ▼
SearchEngine（向量 + FTS + RRF + 重排 + 置信度 + citation）
```

## 启动

### 1. 前置条件

- 已初始化知识库（`npx edk2-opencode --init-edk2-wiki`）
- 本地模型已下载（`~/.edk2-opencode/models/bge-m3`、`bge-reranker-v2-m3`）
- Node.js ≥ 18

### 2. 启动 Web 服务

```powershell
# 进入仓库 web 目录
cd edk2-opencode-v3\web

# （可选）配置 LLM——不配置时网页只显示检索结果列表
# 云端 DeepSeek 仍走官方 OpenAI 兼容接口。推荐生成模型是 deepseek-v4-pro，
# 由 LLM_MODEL 覆盖；其它提供方继续用自己的模型名。
$env:LLM_API_KEY  = "你的API Key"
$env:LLM_BASE_URL = "https://api.deepseek.com"
$env:LLM_MODEL    = "deepseek-v4-pro"

# 其它提供方示例（智谱）：
# $env:LLM_BASE_URL = "https://open.bigmodel.cn/api/paas/v4"
# $env:LLM_MODEL    = "glm-4-flash"

# 启动（默认监听 0.0.0.0:8080，局域网可访问）
node server.js
```

首次提问时，若 daemon 未运行，服务会自动拉起 daemon（`npx edk2-opencode daemon start`）。

### 3. 访问

- 本机：浏览器打开 `http://127.0.0.1:8080`
- 局域网其他机器：`http://<服务器IP>:8080`（如 `http://192.168.1.50:8080`）

## 环境变量

| 变量 | 默认 | 说明 |
|------|------|------|
| `PORT` | `8080` | Web 服务端口 |
| `HOST` | `0.0.0.0` | Web 服务绑定地址（默认所有网卡） |
| `KB_HOST` | `127.0.0.1` | daemon 绑定地址（设 `0.0.0.0` 时 daemon 也对外监听，供其他机器直连 /search） |
| `KB_DATA_DIR` | `~/.edk2-opencode/kb` | 知识库数据目录 |
| `LLM_API_KEY` | — | LLM API Key（不配置则只显示检索结果） |
| `LLM_BASE_URL` | — | OpenAI 兼容接口地址。云端 DeepSeek 为 `https://api.deepseek.com`；智谱、vLLM 等继续用各自地址 |
| `LLM_MODEL` | — | 模型名，只从环境变量读取，服务端不写死。DeepSeek 官方（`api.deepseek.com`）推荐 `deepseek-v4-pro`；其它端点用各自模型名（如 `glm-4-flash`） |
| `LLM_MAX_TOKENS` | `3000` | standard 档单次回答最大 token 数 |
| `LLM_MAX_TOKENS_SIMPLE` | `1600` | simple 档（单点/短问题）最大 token 数 |
| `LLM_MAX_TOKENS_COMPLEX` | `6000` | complex 档（多子问题/对比）最大 token 数 |
| `LLM_CTX_CHARS_COMPLEX` | `16000` | complex 档首次生成的检索上下文字符预算 |
| `LLM_REASONING_EFFORT` | `none` | 上游推理强度（`none`/`low`/`medium`；提高可让复杂问题分解更充分，但更慢） |
| `RERANK_CANDIDATES_COMPLEX` | `24` | complex 档送入重排器的候选数 |
| `RERANK_SNIPPET_CHARS_COMPLEX` | `1200` | complex 档每个候选送入重排器的文本长度 |
| `RERANK_SPAWN_COOLDOWN_MS` | `300000` | 重排服务自动拉起冷却时间（毫秒） |
| `L3_FAITHFULNESS_CHECK` | 开 | 设为 `false` 关闭生成后模型核验，保留本地检查 |
| `L3_REVISION` | 开 | 设为 `false` 关闭自动修订，仍显示核验发现的问题 |
| `ANSWER_CACHE_MAX` | `300` | 答案缓存 LRU 条数 |
| `ANSWER_CACHE_TTL_MS` | `1800000` | 答案缓存 TTL（默认 30 分钟） |
| `SIMILAR_CACHE` | 开 | 设为 `false` 关闭词面相似问法匹配（仍保留完全相同问题的命中） |
| `SIMILAR_CACHE_JACCARD` | `0.72` | 词面 Jaccard 命中阈值（拉丁标识符还必须完全一致） |
| `SEMANTIC_CACHE` | 开 | 设为 `false` 关闭 bge-m3 近义问法匹配 |
| `SEMANTIC_CACHE_THRESHOLD` | `0.93` | 近义问法余弦相似度阈值（越高越严） |
| `FOCUS_TOPIC_ROUTING` | 开 | 设为 `false` 回退：规范类重新用 `source=all` 单次查询，关掉元数据文件 / EFI 数据类型主题、额外综合题分档（有几种 / 顺序 / 什么时候 / 职责），以及「聚焦结果优先于 commits/prs」的合并 |
| `COMPILED_WIKI` | 开 | 设为 `false` / `0` / `off` / `no` 关闭 `edk2-kb/compiled-wiki/pages` 消歧；关闭后缓存不再要求 page id 与 source_paths |
| `FOCUS_QUERY_CAP` | `36` | 单题聚焦查询条数上限 |
| `RELATIONAL_QUERY_EXPANSION` | 开 | 设为 `false` 回退：翻译不再附带关联概念查询，也不再按 SUMMARY.md 补目录邻居。聚焦主题路由不受影响 |

## 回答质量与修订

生成时，每一项检索线索仅关联本次真正装入提示词的段落。检索线索用于定位原文，不会自动变成必答问题。若窗口内没有正文，Web 直接说明缺少证据，不调用回答模型。

本地检查会核对引用编号、没有就近引用的技术断言，以及引文本身是否出现了相关符号、十六进制值、版本和带单位的数值。规则可能对同义表达或单位换算产生误报。字面命中也不能证明语义正确。

开启模型核验时，复杂问题、低相关度回答、包含技术细节或触发本地告警的回答会调用一次核验模型。核验时逐项检查所引段落、版本、否定条件和遗漏的子问题。有问题时最多修订一次。候选稿先通过本地检查，再由模型复核。只有复核通过才发送 `answer_revision`，否则保留原答与告警。初审、修订和复核的请求超时分别为 25、30 和 25 秒，最多新增三次模型调用。

SSE 的 `done.quality` 包含检查状态、修订结果和核验次数。状态 `local` 表示仅作本地检查，`checked` 表示模型核验通过，`flagged` 表示仍有待核实项，`unavailable` 表示核验失败，`incomplete` 表示回答可能不完整，`no_evidence` 表示没有可用正文。告警、核验失败和未完整生成的答复不会写入整答缓存。关闭模型核验时不会自动修改答案。

在仓库根目录运行离线回归，无需模型密钥。

```sh
node --test web/*.test.js
python -m unittest discover -s edk2-kb/eval -p "test_*.py"
node edk2-kb/eval/check_citation_pairs.js
```

最后一项从历史回答的证据中抽取技术词项，分别构造正确引用、编号存在但正文不匹配的引用和无引用样本。只测字面匹配能力。真实模型的回答完整性和忠实度需要配置服务后运行 `python edk2-kb/eval/run_web_eval.py --gate`。评分票数不足、回答流不完整或评分结构异常会使验收失败。

## 聚焦查询与数据源路由

中文综合题会走 `complex`（`dedup=false`，`top_k=30`）。规范类（启动流程、PPI/HOB、Boot/Runtime Services、Event/TPL、内存、变量、SMM、HII、Secure Boot）的聚焦查询打到 `uefi-specs`、`tianocore-wiki` 和 `tianocore-docs`，不把 `edk2-commits` / `edk2-prs` 放进这路。代码规范、PCD、Depex、驱动、构建仍查 `tianocore-docs`；commit / Uncrustify / CI 仍查 `tianocore-wiki`。带下划线或驼峰的标识符、以及 `5.2.2` 这类章节号，在合并时排在提交记录前面。

不需要知识库或 LLM：

```powershell
node --test web/retrieval-routing.test.js
```

`FOCUS_TOPIC_ROUTING=false` 恢复旧的 `source=all` 与旧合并顺序。

`COMPILED_WIKI` 默认开启。命中 `edk2-kb/compiled-wiki/pages/*.md` 后，主题路由和关系扩展使用该页的 `canonical` 与 `sense`，`source_paths.file` 作为精确锚点排在聚焦结果和 docs 路前面，`distinguishes_from.source_paths` 降权。目录邻居只从这些原文出发。页面正文不进入生成上下文，也不写入向量或全文索引。相似缓存只回放相同 `id` 且相同 `source_paths.file` 集合的条目。消歧仍在相似缓存之前。`COMPILED_WIKI=false` 关闭这一层。

命中时，同一次 `/api/ask` 的 SSE 流最多多一条事件，名字是 `compiled_wiki`。这是给界面用的消歧导读，不是检索命中，也不会写进 `results`。载荷只有三个字段：`canonical`；`distinguishes_from`（区分项，沿用种子页字段，每项保留 `id`、`canonical`，以及 `source_paths` 里已有的 `source` 和 `file`）；本页 `source_paths` 的 `source` 和 `file`（原文规格路径，不是编译 Wiki 页）。不包含页面正文、别名列表、url。未命中（包括等长别名冲突）或 `COMPILED_WIKI=false` 时不发这条事件。

```powershell
node --test web/compiled-wiki.test.js web/compiled-wiki.http.test.js
```

## 关系型查询扩展与目录邻居

字面翻译对得上「Driver Supported EFI Version Protocol」，但对不上 `3141_connectcontroller.md` 里「Version 决定 ConnectController 连接顺序」这种换了说法的章节。开启时（默认），同一次查询分析在翻译之外再给 **2 或 3 条**英文关联查询；纯英文问题也会走这一次调用，否则没有地方挂上关联概念。这路只打 `tianocore-docs`，每路最多留下 4 条非 commit/PR 命中。合并顺序仍由聚焦路由决定：有主题或精确锚点时，关联命中排在聚焦结果和 docs 路之后；否则走原来的交错合并。

目录邻居不再按目录名另发 `/search`。已召回的 `SUMMARY.md` 片段，或该文档仓库磁盘上的 `SUMMARY.md`，按链接的父目录认兄弟节（GitBook 的缩进经常把 3.14.1 和 3.14.2 写成同一级）。正文优先用本轮已经召回的 chunk；没有的话再读仓库里的 markdown，不重建向量索引。`3141` 的邻居是同目录的 `3142`，不是第 9 章的结构体页；跨章的那一跳靠关联查询，不靠死规则。

```powershell
$env:RELATIONAL_QUERY_EXPANSION = "false"   # 关掉关联查询和目录邻居
```

不需要知识库或 LLM：

```powershell
node --test web/retrieval-expansion.test.js web/retrieval-routing.test.js web/similar-cache.test.js web/similar-cache.http.test.js
```

`question.txt` 的全量 Q 评测需要本地索引和 LLM Key，这里没有跑。

## 相似问题缓存

重复或措辞接近的问题会跳过检索、重排和 LLM，把已生成的回答按原 SSE 事件回放。实现见 `similar-cache.js`。

命中分三档，从便宜到贵：

1. **exact**：大小写和空白规范化后问题文本相同。在联系知识库 daemon 之前返回。
2. **lexical**：标点、空格、礼貌前后缀（「请问…呢」），以及少量高频中文改写（「怎么 / 如何」「哪几种 / 哪些」「是什么 / 什么是」）。同样不访问 daemon。拉丁标识符必须一致，因此「如何编写 INF」不会复用「如何编写 DEC」的答案；「不是什么是 PCD」也不会复用「什么是 PCD」。
3. **semantic**：daemon `/embed`（bge-m3）余弦相似度 **大于** `0.93`。只在前两档未命中时计算；向量在回答写完后异步挂上，失败只影响这一档。

不会缓存、也不会回放追问（「详细说说」「上面那个」「它和 PCD 的区别」）。网页每次都会带上 `history`，独立技术问题仍然写入缓存。`{"fresh":true}` 跳过查找，并用新回答覆盖该问题的旧条目。

失效：默认 30 分钟 TTL；进程内 Map，重启 Web 服务立即清空。知识库重建后重启服务，或对同一问题发一次 `fresh:true`。

验证（不需要知识库或 LLM）：

```powershell
node --test web/similar-cache.test.js web/similar-cache.http.test.js
```

服务已启动时，第二次以及近义问法的 SSE `done` 事件里 `from_cache` 为 true，`cache_match` 为 `exact` / `lexical` / `semantic`，且 `searchCalls` 为 0：

```powershell
curl -N -X POST http://127.0.0.1:8080/api/ask -H "Content-Type: application/json" `
  -d '{"question":"PCD 有哪些类型"}'
curl -N -X POST http://127.0.0.1:8080/api/ask -H "Content-Type: application/json" `
  -d '{"question":"PCD有哪几种类型？"}'
curl -N -X POST http://127.0.0.1:8080/api/ask -H "Content-Type: application/json" `
  -d '{"question":"PCD 有哪些类型","fresh":true}'
```

## 接口

| 接口 | 说明 |
|------|------|
| `GET /` | 问答页面 |
| `POST /api/ask` | 提问：`{"question":"..."}` → `{question, results, llm:{answer, model}, daemon}` |
| `GET /api/status` | 服务状态（daemon 健康、LLM 配置、KB 目录） |
| `GET /healthz` | 本服务存活检查 |

## 安全提示

- daemon 无鉴权。`KB_HOST=0.0.0.0` 时，局域网内任何知道端口者均可调用 `/search`（只读检索）。敏感环境请仅在可信内网部署，或后续在 web 服务加 token 校验。
- LLM API Key 保存在服务器环境变量中，不会下发到浏览器。
- 已有部署的 `web/.env` 被 gitignore，仓库更新不会改到它。云端 DeepSeek 路径请在本机把 `LLM_MODEL` 改为 `deepseek-v4-pro` 后重启 Web 服务。离线配置 `web/.env.ollama` 仍是 `qwen2.5:14b`。

## 公网 MCP 服务（供 opencode 用户使用）

知识库 RAG 可以作为一个独立 MCP 服务，运行在本机并暴露到公网。
**用户只需在 opencode 里配置一个 remote MCP，无需下载任何 EDK2 资料。**

```powershell
# 一键启动：MCP 服务（固定端口 18765）+ cloudflared 公网隧道
.\start-mcp.ps1

# 服务已运行，只管理隧道
.\start-mcp.ps1 -TunnelOnly

# 自定义端口
.\start-mcp.ps1 -Port 18000
```

脚本会打印给用户的 opencode 配置片段：

```json
{
  "mcp": {
    "edk2-kb": {
      "type": "remote",
      "url": "https://<公网地址>.trycloudflare.com/mcp",
      "enabled": true
    }
  }
}
```

> 注意：trycloudflare 隧道地址是临时的，重启 `start-mcp.ps1` 会更换地址，
> 需要把新 URL 重新发给用户。完整用户安装说明见 `MCP安装指南.md`。

## 验证

```powershell
# 服务存活
curl http://127.0.0.1:8080/healthz

# 提问（检索 + LLM 回答）
curl -X POST http://127.0.0.1:8080/api/ask -H "Content-Type: application/json" `
  -d '{"question":"PcdDebugPrintErrorLevel"}'

# 状态
curl http://127.0.0.1:8080/api/status
```

## Phase 2 说明（2026-08-21）

- **切分 v2（需重建知识库生效）**：规则句粒度（spec/规范 markdown 1200 字符）、
  表格/代码块保护、词法主题间隙边界（语义感知的无模型代理）、重叠 0（句尾锚定，
  无重复文本）、`section_level` 层级元数据、commit/PR `date` 时间戳（旧 commit 检索降权）。
  重建命令（先在 Python 环境装依赖 `pip install -r edk2-kb/requirements.txt`）：
  ```powershell
  npx edk2-opencode --init-edk2-wiki
  ```
- **词表收敛**：中文扩展规则单一事实源 `edk2-kb/expansion_rules.json`，
  web 与 daemon 共同加载（daemon 仅对含中文的查询生效，英文查询行为不变）。
- **简单问题扩写兜底**：短中文问题自动生成 2-3 个英文改写，按"主题锚定 +
  检索增益"双重校验，无增益的改写直接废弃（不用余弦阈值）。
- **评测工具**：
  - `python edk2-kb/eval/tier_monitor.py`：按 simple/standard/complex 档位
    聚合 trace.jsonl 的延迟/长度/引用/忠实度回归监控；
  - `python edk2-kb/eval/run_web_eval.py`：全链路 LLM-judge 评测
    （faithfulness + relevancy 双轴评分，按档位分组，输出报告）。

## Phase 3/4 说明（2026-08-21）

LambdaMART 学习排序 + 上线门控。训练数据不足时自动提示退化方案
（保持 BGE cross-encoder 精排不变）。

```powershell
# 1. 打标（需知识库就绪；每条 (query, chunk) 由 LLM-judge 打 0/1/2 相关度）
python edk2-kb/eval/label_pipeline.py `
  --data-dir "$env:USERPROFILE\.edk2-opencode\kb\data" `
  --synthetic 30 --out edk2-kb/rank/ltr_labels.jsonl

# 2. 训练 LambdaMART（lightgbm；标签 <300 行时拒绝训练并提示退化）
python edk2-kb/rank/train_ranker.py --labels edk2-kb/rank/ltr_labels.jsonl

# 3. 启用（daemon 环境变量，重启 daemon 生效）
$env:EDK2_LTR_MODEL = "edk2-kb/rank/ranker.txt"

# 4. 上线门控（faithfulness>=4.6 且 relevancy>=4.4 才 PASS，退出码供 CI）
python edk2-kb/eval/run_web_eval.py --gate
```
