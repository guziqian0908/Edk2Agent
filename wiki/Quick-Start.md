# 从一份 INF 规范开始

目标是在浏览器里查到 `FixedPcd` 的原文。只需要 Git、带 SQLite FTS5 的 Python 和可下载依赖的网络。直接运行 Python 服务不需要 npm、GitHub 登录或大模型。

已有索引时跳到第 3 步，把 `../edk2-demo` 替换成包含 `data/` 的知识库根目录。已有服务时直接做第 4 步，使用实际端口。

## 1. 准备独立目录

请使用空闲的 `../edk2-demo` 路径。初始化脚本会同步资料仓库，可能重置本地修改，并重新生成处理结果。不要在里面放开发中的文件。已有源码时，只执行第三行。

```sh
git clone https://github.com/guziqian0908/Edk2Agent.git
cd Edk2Agent
git clone --depth 1 https://github.com/tianocore-docs/edk2-InfSpecification.git ../edk2-demo/data/tianocore-docs/repos/edk2-InfSpecification
```

第三行成功后，`repos/` 下应有 `edk2-InfSpecification/`。如果克隆失败，先修好网络或路径再继续。空的 `repos/` 可能触发下载更多规范仓库。

## 2. 创建虚拟环境并建库

在项目根目录操作。`--skip-wiki` 关闭 Wiki 抓取，`--skip-index` 跳过向量索引。文本和符号索引仍然生成。

### Windows PowerShell

```powershell
python -m venv ../edk2-demo/venv
$py = "../edk2-demo/venv/Scripts/python.exe"
& $py -m pip install "fastmcp>=2.14,<3" uvicorn requests beautifulsoup4 tqdm
$env:EDK2_KB_DATA = (Resolve-Path ../edk2-demo/data).Path
& $py edk2-kb/fetchers/init_kb.py --skip-wiki --skip-index
```

### Linux / macOS

```sh
python3 -m venv ../edk2-demo/venv
py=../edk2-demo/venv/bin/python
"$py" -m pip install "fastmcp>=2.14,<3" uvicorn requests beautifulsoup4 tqdm
EDK2_KB_DATA="$PWD/../edk2-demo/data" "$py" edk2-kb/fetchers/init_kb.py --skip-wiki --skip-index
```

## 3. 启动知识库服务

保持这个窗口运行。后续重启只需重复这一步。以下命令使用第 2 步建立的环境，已有知识库也可换用自己的 Python 解释器。

**Windows PowerShell**

```powershell
../edk2-demo/venv/Scripts/python.exe edk2-kb/mcp_server.py --data-dir ../edk2-demo --port 18765
```

**Linux / macOS**

```sh
../edk2-demo/venv/bin/python edk2-kb/mcp_server.py --data-dir ../edk2-demo --port 18765
```

## 4. 核对结果

1. 打开 [GET /health](http://127.0.0.1:18765/health)。`ready`、`fts_available` 应为 `true`，`indexed_documents` 应大于零。纯文本模式下 `chroma_available=false` 正常。
2. 打开 [GET /search](http://127.0.0.1:18765/search?query=FixedPcd&top_k=3)。核对 `2.14 PCD Sections`、`3.8 PCD Sections` 对应的段落。默认按文件去重，`top_k=3` 也可能只有两条。
3. 使用完毕，在启动服务的终端按 Ctrl+C。要继续接入客户端则保持服务运行。

Windows 实测使用 Python 3.14.8、FastMCP 2.14.7 和 INF 规范 `4a26be3`，47 个文件生成 620 个片段。上游内容改变后数量可以不同。

**下一步** · [连接 MCP](https://github.com/guziqian0908/Edk2Agent/wiki/CLI-and-MCP) · [使用 Web 问答](https://github.com/guziqian0908/Edk2Agent/wiki/Web-QA) · [扩大检索范围](https://github.com/guziqian0908/Edk2Agent/wiki/Knowledge-Base)
