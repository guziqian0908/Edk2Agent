"""Real HTTP smoke test. Install fastmcp and uvicorn to enable it."""
import importlib.util
import json
import os
from pathlib import Path
import multiprocessing
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.request

KB = Path(__file__).resolve().parents[1]


def serve(tmp):
    sys.path.insert(0, str(KB))
    os.environ["EDK2_TRACE_FILE"] = str(Path(tmp) / "local.jsonl")
    sys.argv = ["mcp_server.py", "--data-dir", tmp]
    import mcp_server
    mcp_server.main()


@unittest.skipUnless(all(importlib.util.find_spec(n) for n in ("fastmcp", "uvicorn")),
                     "requires daemon dependencies")
class DaemonHTTP(unittest.TestCase):
    def test_late_ready_signal_cannot_resurrect_closed_state(self):
        # The other offline evaluators assert that neither the search engine
        # nor its runtime dependencies are imported into the test process.
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp) / "daemon.json"
            subprocess.run([sys.executable, "-c", """
from mcp_server import _StateWriter
import sys
writer = _StateWriter(sys.argv[1])
writer.update(ready=False)
if not writer.state_file.is_file():
    raise RuntimeError("No initial state")
writer.close()
writer.update(ready=True)
""", str(state)], cwd=KB, check=True, timeout=30)
            self.assertFalse(state.exists())

    def test_dynamic_port_health_and_search(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            docs = root / "data" / "processed"
            docs.mkdir(parents=True)
            file = docs / "snippet.txt"
            file.write_text("ReadFlag returns EFI_NOT_FOUND", encoding="utf8")
            (docs / "documents.json").write_text(json.dumps([
                dict(path=str(file), title="ReadFlag", file=file.name, source="tianocore-docs")
            ]), encoding="utf8")
            proc = multiprocessing.get_context("spawn").Process(target=serve, args=(tmp,))
            proc.start()
            try:
                until = time.monotonic() + 30
                while time.monotonic() < until and proc.is_alive():
                    try:
                        state = json.loads((root / "daemon.json").read_text(encoding="utf8"))
                        url = state["url"]
                        self.assertTrue(url.startswith("http://127.0.0.1:"))
                        with urllib.request.urlopen(url + "/health", timeout=2) as response:
                            health = json.load(response)
                        if health["ready"]:
                            break
                    except (OSError, json.JSONDecodeError):
                        pass
                    time.sleep(.1)
                else:
                    self.fail(f"Daemon did not start (exit code {proc.exitcode})")
                self.assertEqual(health["indexed_documents"], 1)
                with urllib.request.urlopen(url + "/pcd-evidence", timeout=5) as response:
                    self.assertEqual(json.load(response)["results"], [])
                self.assertFalse(health["chroma_available"])
                with urllib.request.urlopen(url + "/search?query=ReadFlag", timeout=5) as response:
                    self.assertEqual(json.load(response)["results"][0]["file"], file.name)
            finally:
                if proc.is_alive():
                    proc.terminate()
                proc.join(timeout=10)
                self.assertFalse(proc.is_alive())


if __name__ == "__main__":
    unittest.main()
