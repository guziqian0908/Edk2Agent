# Edk2Agent Web 问答服务

Web 服务通过本地知识库检索原文，再调用兼容 OpenAI 的模型生成回答。使用源码运行，npm 包不含本目录。纯检索请直接使用知识库的 `/search` 接口。

[首次建库](https://github.com/guziqian0908/Edk2Agent/wiki/Quick-Start) · [模型配置与 SSE 事件](https://github.com/guziqian0908/Edk2Agent/wiki/Web-QA) · [评测报告](../edk2-kb/eval/PHASE7.md)

## 启动

先启动知识库服务。将 `web/.env.example` 复制为 `web/.env`（已有配置时保留原文件），填入 `LLM_BASE_URL`、`LLM_API_KEY` 和 `LLM_MODEL`。在仓库根目录用 PowerShell 运行以下示例，已有知识库请替换路径。

```powershell
$env:HOST = "127.0.0.1"
$env:PORT = "18080"
$env:KB_DATA_DIR = (Resolve-Path ../edk2-demo).Path
$env:ENABLE_RERANK = "false"
$env:SEMANTIC_CACHE = "false"
node web/server.js
```

访问 [服务状态](http://127.0.0.1:18080/api/status) 核对 `daemon_health.ready`、`llm_configured`，再到 [问答页面](http://127.0.0.1:18080/) 提问。`llm_configured` 只说明配置齐全。示例关闭重排和语义缓存以适配轻量文本索引。

## 环境变量

| 变量 | 默认 | 说明 |
|------|------|------|
| `PORT` | `8080` | Web 服务端口 |
| `HOST` | `0.0.0.0` | Web 服务绑定地址（默认所有网卡） |
| `KB_HOST` | `127.0.0.1` | daemon 绑定地址（设 `0.0.0.0` 时 daemon 也对外监听，供其他机器直连 /search） |
| `KB_DATA_DIR` | `~/.edk2-opencode/kb` | 知识库根目录，包含 `data/` 和 `daemon.json` |
| `LLM_API_KEY` | — | 问答必填。只查原文请直接使用知识库检索接口 |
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

模型核验可发现引用不符、缺少条件和漏答。普通问题可先展示草稿。部分高风险问题会暂存模型输出，只提前展示从现有证据提取的带引用首段。关闭模型核验仍有本地检查和高风险拦截。

客户端应按顺序处理 SSE。用 `results` 更新证据列表，用 `delta.text` 追加正文，用 `answer_revision.answer` 覆盖整篇回答，即使内容为空也要执行。若有 `done.quality`，读取 `status` 和 `leadRetained`。遇到 `error` 时可能没有后续 `done`。

`local` 表示仅作本地检查，`checked` 表示核验通过。`flagged`、`unavailable`、`incomplete` 分别表示存在疑点、核验未完成、可能漏答。`guarded` 只展示可支持的部分，`blocked` 拦截未核实回答，`no_evidence` 在缺少证据时提前拒答。后几类不能视为完整通过。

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

符合缓存条件且命中的独立问题可跳过检索、重排和 LLM，把已生成的回答按原 SSE 事件回放。实现见 `similar-cache.js`。

命中分三档，从便宜到贵：

1. **exact**：大小写和空白规范化后问题文本相同。在联系知识库 daemon 之前返回。
2. **lexical**：标点、空格、礼貌前后缀（「请问…呢」），以及少量高频中文改写（「怎么 / 如何」「哪几种 / 哪些」「是什么 / 什么是」）。同样不访问 daemon。拉丁标识符必须一致，因此「如何编写 INF」不会复用「如何编写 DEC」的答案；「不是什么是 PCD」也不会复用「什么是 PCD」。
3. **semantic**：daemon `/embed`（bge-m3）余弦相似度 **大于** `0.93`。只在前两档未命中时计算；向量在回答写完后异步挂上，失败只影响这一档。

不会缓存、也不会回放追问（「详细说说」「上面那个」「它和 PCD 的区别」）。网页每次都会带上 `history`，独立技术问题仍然写入缓存。`{"fresh":true}` 跳过整答缓存查找。只有符合缓存条件的新回答才会写入。高风险拦截路径不回放整答。

失效：默认 30 分钟 TTL；进程内 Map，重启 Web 服务立即清空。知识库重建后重启服务，或对同一问题发一次 `fresh:true`。

验证（不需要知识库或 LLM）：

```powershell
node --test web/similar-cache.test.js web/similar-cache.http.test.js
```

命中整答缓存时，`done` 事件可见 `from_cache=true` 和 `cache_match`。验证时请使用已生成且符合缓存条件的回答，检查 `searchCalls`，再与 `fresh=true` 的请求比较。

## 接口

| 接口 | 说明 |
|------|------|
| `GET /` | 问答页面 |
| `POST /api/ask` | 请求 `{"question":"...","fresh":true}`，响应为 `text/event-stream`，`fresh` 可选 |
| `GET /api/status` | 服务状态（daemon 健康、LLM 配置、KB 目录） |
| `GET /healthz` | 本服务存活检查 |

## 部署与隐私

个人使用请将 Web 和知识库限制在回环地址。不要将无鉴权的服务直接暴露到公网。使用远程模型前确认问题、历史消息、原文片段和待核验回答可以外发。不要提交密钥或包含私有内容的评测记录。

使用 MCP 客户端时可直接连接知识库的 [MCP 端点](https://github.com/guziqian0908/Edk2Agent/wiki/CLI-and-MCP)。无需启动 Web。

## 历史实现笔记

以下记录早期检索与训练流程。当前对照实验使用[第七阶段评测流程](../edk2-kb/eval/PHASE7.md)。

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
