# 选择资料和构建索引

从问题决定需要哪些原文。比如查 INF 中的声明先用 INF 规范，核对平台赋值再加入 DSC，检查包里的声明则补充 DEC。查运行时 API 时把对应版本的 UEFI 或 PI 规范也放进来。

| `source` | 可检索的资料 | 常见用途 |
| --- | --- | --- |
| `tianocore-docs` | TianoCore 文档仓库 | 文件语法、构建规则和开发指南 |
| `tianocore-wiki` | 上游 Wiki | 工程流程和操作说明 |
| `uefi-specs` | 已导入的 UEFI、PI、ACPI 规范 | 接口、时序和限制 |
| `edk2-mdepkg` | MdePkg 源文件 | 类型、声明和代码注释 |
| `edk2-prs`、`edk2-commits` | 已导入的 PR、提交记录 | 追溯具体改动 |

`source=all` 只查当前索引中实际存在的资料。下载项目代码不会自动带齐上表内容。判断规范要求时，先确认规范版本和章节，再参考实现与变更记录。

## 目录对照

以[示例库](https://github.com/guziqian0908/Edk2Agent/wiki/Quick-Start)为例，建议传入绝对路径以免启动目录不同。

| 位置 | 用途 | 示例 |
| --- | --- | --- |
| `EDK2_KB_DATA` | 供 `init_kb.py` 写入数据 | `../edk2-demo/data` |
| `--data-dir` | 供 `mcp_server.py` 读取知识库根目录 | `../edk2-demo` |
| `KB_DATA_DIR` | 让 Web 使用同一知识库根目录 | `../edk2-demo` |
| `data/fts_index.db` | SQLite 全文与符号索引 | 相对根目录 |
| `daemon.json` | 服务运行信息和端口 | 相对根目录 |

## 给示例库加入 DEC 和 DSC

先停止使用此示例库的 Web 和 Python 服务。以下操作限定在快速开始的专用目录，脚本会同步其中的仓库，**可能执行 `git reset --hard origin/main`**。如需保留现有资料或固定版本，请另建目录。

```powershell
git clone --depth 1 https://github.com/tianocore-docs/edk2-DecSpecification.git ../edk2-demo/data/tianocore-docs/repos/edk2-DecSpecification
git clone --depth 1 https://github.com/tianocore-docs/edk2-DscSpecification.git ../edk2-demo/data/tianocore-docs/repos/edk2-DscSpecification
$env:EDK2_KB_DATA = (Resolve-Path ../edk2-demo/data).Path
../edk2-demo/venv/Scripts/python.exe edk2-kb/fetchers/init_kb.py --skip-wiki --skip-index
```

重新启动两个服务。查询 `PcdsFixedAtBuild` 时，分别看 DEC 和 DSC 的文件路径、节名和字段含义，避免拼接不同示例中的值。需要同一文件的多个段落时，HTTP 搜索可传 `dedup=false`。

## 复现评测用的扩充库

1. 按[第二阶段文档](https://github.com/guziqian0908/Edk2Agent/blob/main/edk2-kb/eval/PHASE2.md)准备七个文档仓库及元数据。
2. 按[第六阶段构建记录](https://github.com/guziqian0908/Edk2Agent/blob/main/edk2-kb/eval/PHASE6.md)固定 TianoCore Wiki、MdePkg 和三份规范的版本，使用 [build_reference_kb.py](https://github.com/guziqian0908/Edk2Agent/blob/main/edk2-kb/fetchers/build_reference_kb.py) 输出到新目录。
3. 保存 `reference-manifest.json`，核对来源和片段数，重启服务并查 `/health`。不要混用旧库的向量索引。

第七阶段沿用这份扩充库。其 37,322 个片段来自 781 份文档、364 页 Wiki、157 份规范 RST 和 739 份 MdePkg 文件，不含完整的 PR 和提交历史。小型示例库只能验证流程，无法重现这些分数。

## 旧索引维护

若全文查询正常但 `symbol_index=false`，先备份数据库并停止服务。确认文件为项目生成的兼容 FTS 库后，可用 [evidence_index.py](https://github.com/guziqian0908/Edk2Agent/blob/main/edk2-kb/fetchers/evidence_index.py) 补建符号索引。

```sh
python edk2-kb/fetchers/evidence_index.py --fts-db ../edk2-demo/data/fts_index.db
```

用建库环境里的 Python 执行。重启后检查 `/health` 中的 `symbol_index`，再查一个具体标识符。若正文已经变更，应从资料重新建库。

[返回首页](https://github.com/guziqian0908/Edk2Agent/wiki) · [连接客户端](https://github.com/guziqian0908/Edk2Agent/wiki/CLI-and-MCP) · [排错](https://github.com/guziqian0908/Edk2Agent/wiki/Troubleshooting)
