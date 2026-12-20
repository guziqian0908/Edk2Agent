"""Create a separate local FTS + symbol KB from checked out reference sources."""
import argparse
import hashlib
import json
import os
import shutil
import subprocess
from collections import Counter
from pathlib import Path

RELEASES = {"UEFI": "UEFI_2.11", "PI": "PI_1.10", "ACPI": "ACPI_6.5"}
WIKI = "tianocore-wiki.github.io"


def extended(path):
    path = path.resolve()
    if os.name == "nt" and path.drive.endswith(":"):
        return Path("\\\\?\\" + str(path))
    return path


def validate(documents):
    files = {(d["source"], d.get("file", "")) for d in documents}
    needed = {
        ("tianocore-wiki", "development/contribution-guides/edk_ii_development_process.md"),
        ("tianocore-wiki", "development/design-architecture/pi_boot_flow.md"),
        ("edk2-mdepkg", "Include/Library/PcdLib.h"),
        ("uefi-specs", "UEFI_2.11/source/07_Services_Boot_Services.rst"),
        ("uefi-specs", "UEFI_2.11/source/08_Services_Runtime_Services.rst"),
    }
    missing = sorted(needed - files)
    for version in RELEASES.values():
        if not any(f.startswith(version + "/") for s, f in files if s == "uefi-specs"):
            missing.append(("uefi-specs", version))
    if not any(s == "tianocore-docs" for s, _ in files) or missing:
        raise ValueError(f"Incomplete reference corpus, check docs and missing sources {missing}")
    return dict(files=dict(Counter(s for s, _ in files)),
                chunks=dict(Counter(d["source"] for d in documents)))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--docs", type=Path, required=True, help="Existing tianocore-docs directory")
    parser.add_argument("--sources", type=Path, required=True, help="Parent of the five Git checkouts")
    parser.add_argument("--out", type=Path, required=True, help="New KB data directory")
    args = parser.parse_args()
    sources, docs, out = map(extended, (args.sources, args.docs, args.out))
    if out.exists() or any(p == out or p in out.parents for p in (sources, docs)):
        parser.error("Use a new output directory outside the inputs")
    versions = {f"{name}-Specification-Release": version for name, version in RELEASES.items()}
    commits = {}
    for repo in [*versions, WIKI, "edk2"]:
        path = sources / repo
        commits[repo] = subprocess.check_output(["git", "-C", str(path), "rev-parse", "HEAD"],
                                                text=True).strip()
    for repo, version in versions.items():
        subject = subprocess.check_output(["git", "-C", str(sources / repo), "log", "-1", "--format=%s"],
                                          text=True).strip()
        if subject != "Release " + version:
            parser.error(f"Check {repo} version before indexing as {version}: {subject}")
    if not (sources / "edk2/MdePkg/Include/Library/PcdLib.h").is_file():
        parser.error("MdePkg checkout is missing PcdLib.h")
    if not (docs / "metadata.json").is_file():
        parser.error("Missing tianocore-docs metadata.json")
    out.mkdir(parents=True)
    os.environ["EDK2_KB_DATA"] = str(out)
    import init_kb
    import add_wiki_git
    import add_mdepkg
    shutil.copytree(docs, init_kb.DOCS_DIR, ignore=shutil.ignore_patterns(".git"))
    for repo, version in versions.items():
        dest = out / "uefi-specs" / version / "source"
        dest.mkdir(parents=True)
        for path in (sources / repo / "source").glob("*.rst"):
            shutil.copyfile(path, dest / path.name)
    for path in sorted((sources / WIKI).rglob("*.md")):
        rel = path.relative_to(sources / WIKI)
        if not any(part.startswith(".") for part in rel.parts):
            target = add_wiki_git.SRC / rel
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(path, target)
    shutil.copytree(sources / "edk2/MdePkg", add_mdepkg.SRC,
                    ignore=lambda path, names: ["Library"] if Path(path).name == "MdePkg" else [])
    init_kb.process_documents()
    add_wiki_git.process()
    documents, _ = add_mdepkg.process()
    manifest = validate(documents)
    if init_kb.build_fts_index() != len(documents):
        raise ValueError("Index and source counts differ")
    manifest["commits"] = commits
    manifest["fts_sha256"] = hashlib.sha256((out / "fts_index.db").read_bytes()).hexdigest()
    data = json.dumps(manifest, indent=2)
    (out / "reference-manifest.json").write_text(data, encoding="utf-8")
    print(data)


if __name__ == "__main__":
    main()
