"""Dependency-free helpers shared by both index builders and retrieval."""
import argparse
import re
import sqlite3
from contextlib import closing
from pathlib import Path

# Keep underscore identifiers intact. FTS5 unicode61 treats "_" as whitespace.
_IDENTIFIER = re.compile(r'(?<![A-Za-z0-9_])[A-Za-z][A-Za-z0-9_]{3,95}(?![A-Za-z0-9_])')
_CAMEL = re.compile(r'[a-z][A-Z]|[A-Z]{2,}[a-z]+[A-Z]')
_GUID = re.compile(r'(?<![0-9a-f])[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?![0-9a-f])')
_TOKEN = re.compile(_GUID.pattern + "|" + _IDENTIFIER.pattern, re.ASCII | re.I)


def symbols(text):
    """Extract technical identifiers in user order, once per chunk."""
    tokens = {}
    for match in _TOKEN.finditer(text):
        word = match.group()
        if ('-' in word or '_' in word or _CAMEL.search(word) or
                re.match(r'\s*\(', text[match.end():match.end() + 4]) or
                (word.isupper() and len(word) >= 8)):
            tokens[word.lower()] = None
    return list(tokens)


def build_symbol_index(conn, rows):
    """Index the same pid namespace as docs, in the caller's transaction."""
    conn.execute("""CREATE TABLE symbol_hits (
        symbol TEXT, source TEXT, pid INTEGER, priority INTEGER,
        PRIMARY KEY(symbol, source, pid)) WITHOUT ROWID""")

    def records():
        for pid, source, title, _, file, _, section, body in rows:
            headings = set(symbols(' '.join((title or '', section or '', file or ''))))
            for name in headings.union(symbols(body)):
                yield name, source, pid, int(name in headings)

    conn.executemany("INSERT INTO symbol_hits VALUES(?,?,?,?)", records())


def backfill_symbols(database):
    """Refresh only the derived table. A failed build preserves the old one."""
    with closing(sqlite3.connect(database.resolve(strict=True).as_uri() + "?mode=rw",
                                 uri=True)) as conn, conn:
        conn.execute("BEGIN IMMEDIATE")
        conn.execute("DROP TABLE IF EXISTS symbol_hits")
        with closing(conn.execute(
                "SELECT pid,source,title,url,file,repo,section,body FROM docs")) as rows:
            build_symbol_index(conn, rows)
        return conn.execute("SELECT count(*) FROM symbol_hits").fetchone()[0]


def rst_to_markdown_headings(text):
    """RST heading styles are local to a document, in order of first use.

    Distinguish overlined titles from simple underlines. Leave indented
    code, grid tables and standalone transitions alone.
    """
    lines = text.splitlines()
    styles = {}
    out = []
    i = 0

    def adornment(line):
        return bool(re.fullmatch(r"""([=\-~^"'+*:._#\x60])\1{1,}\s*""", line))

    while i < len(lines):
        line = lines[i]
        over = (adornment(line) and i + 2 < len(lines)
                and lines[i + 2].rstrip() == line.rstrip())
        title = lines[i + int(over)]
        if (i + 1 < len(lines) and title.strip() and not title[0].isspace()
                and not title.startswith(('.. ', '#')) and not adornment(title)
                and (over or adornment(lines[i + 1]))):
            style = (over, (line if over else lines[i + 1])[0])
            level = styles.setdefault(style, min(6, len(styles) + 1))
            out.append('#' * level + ' ' + title.strip())
            i += 3 if over else 2
        else:
            out.append(line)
            i += 1
    return '\n'.join(out)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Backfill symbols from an existing FTS5 index")
    parser.add_argument("--fts-db", type=Path, required=True)
    print("Indexed symbol/chunk pairs:", backfill_symbols(parser.parse_args().fts_db))
