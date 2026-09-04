#!/usr/bin/env python3
"""Measure prose comments against code in a change, and fail when prose runs high.

Comments must earn their keep (AGENTS.md). The failure this catches is always the
same shape: four lines of config with thirty lines of explanation around them.

Three buckets per line:
  code        statements, declarations, markup
  functional  machine-read annotations. Build tags, //go:embed, //go:wasmexport,
              +kubebuilder markers, JSDoc @param/@returns/@typedef, nolint and
              eslint directives. A tool reads these; they are not explanation.
  prose       every other comment. The bucket this gates on.

Prose is scored against code, not against total lines, so adding blank lines or
type annotations can't dilute the number.

Non-code files (markdown, JSON, images, lockfiles) are reported separately and
never scored: docs are prose by definition. They are surfaced because a large
generated-artifact churn is worth seeing in the same table.

Usage:
  python3 scripts/check_comments.py                    # working tree vs HEAD
  python3 scripts/check_comments.py --base origin/main # a whole branch
  python3 scripts/check_comments.py --all              # whole-repo baseline
  python3 scripts/check_comments.py --show             # print each prose line
  python3 scripts/check_comments.py --threshold 8      # loosen the gate
"""

from __future__ import annotations

import argparse
import re
import subprocess
import sys
from pathlib import Path

DEFAULT_THRESHOLD = 5.0
MIN_ALLOWANCE = 8

LINE_COMMENT = {
    ".go": ("//",),
    ".js": ("//",),
    ".mjs": ("//",),
    ".cjs": ("//",),
    ".ts": ("//",),
    ".tsx": ("//",),
    ".jsx": ("//",),
    ".css": (),
    ".py": ("#",),
    ".sh": ("#",),
    ".bash": ("#",),
    ".yaml": ("#",),
    ".yml": ("#",),
    ".just": ("#",),
    ".html": (),
    ".tmpl": (),
}
BLOCK_COMMENT = {".go", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".css", ".html", ".tmpl"}
CODE_EXTS = set(LINE_COMMENT)
EXTRA_CODE_NAMES = {"Justfile", "Makefile", "Dockerfile"}
RECIPE_HEADER = re.compile(r"^[a-z][\w-]*(\s+[@*+]?[A-Za-z_][\w-]*(=(\'[^\']*\'|\"[^\"]*\"))?)*\s*:")

FUNCTIONAL = re.compile(
    r"""^(
      go:(build|embed|generate|wasmexport|wasmimport|linkname|noescape)\b
    | \+(kubebuilder|optional|required|listType|groupName)\b
    | nolint\b | lint:\S+ | gocyclo\b | revive:\S+
    | eslint\S* | prettier-ignore\b | jshint\b | globals\b
    | @(ts-\S+|type|param|returns?|typedef|property|prop|element|fires|template
       |example|throws|yields?|augments|extends|implements|enum|callback|module
       |constant|readonly|private|protected|public|abstract|override|satisfies
       |see|link|deprecated|since|default|import|exports?)\b
    | istanbul\s+ignore\b | c8\s+ignore\b | v8\s+ignore\b
    | pragma:\S+ | type:\s*ignore\b | noqa\b | pylint:\S+ | mypy:\S+ | fmt:\s*(on|off)\b
    | !\s*/ | shellcheck\s+\S+
    | \#\!\s*/
    )""",
    re.X,
)
SHEBANG = re.compile(r"^#!")
EMPTY_COMMENT = re.compile(r"^[*/\s]*$")

def is_code_file(path: str) -> bool:
    p = Path(path)
    return p.suffix in CODE_EXTS or p.name in EXTRA_CODE_NAMES

def comment_starts(path: str) -> tuple[str, ...]:
    return LINE_COMMENT.get(Path(path).suffix, ("#",))

def strip_comment_marks(line: str, starts: tuple[str, ...]) -> str | None:
    """Return the comment body, or None when the line is not comment-only.

    Only whole-line comments are scored. A trailing comment on a code line is
    counted as code: it is already paying its way by riding a real statement.
    """
    s = line.strip()
    if not s:
        return None
    for mark in starts:
        if s.startswith(mark):
            return s[len(mark) :].strip()
    if s.startswith("/*") or s.startswith("*/") or s.startswith("*"):
        return s.lstrip("/*").rstrip("*/").strip()
    if s.startswith("<!--"):
        return s[4:].replace("-->", "").strip()
    return None

def justfile_help(lines: list[str], i: int) -> bool:
    """Is lines[i] part of a comment block that a recipe header closes?"""
    for nxt in lines[i + 1 :]:
        s = nxt.strip()
        if not s:
            return False
        if s.startswith("#"):
            continue
        return bool(RECIPE_HEADER.match(s))
    return False

def classify(lines: list[str], path: str) -> tuple[int, int, int, list[str]]:
    """-> (code, functional, prose, prose_lines)"""
    starts = comment_starts(path)
    block = Path(path).suffix in BLOCK_COMMENT
    recipes = Path(path).name in ("Justfile", "justfile")
    code = functional = 0
    prose_lines: list[str] = []
    in_annotation = False
    for i, raw in enumerate(lines):
        if not raw.strip():
            in_annotation = False
            continue
        body = strip_comment_marks(raw, starts)
        if body is None:
            code += 1
            in_annotation = False
            continue
        if not body or EMPTY_COMMENT.match(body):
            continue
        if FUNCTIONAL.match(body) or SHEBANG.match(body):
            functional += 1
            in_annotation = True
            continue
        if recipes and justfile_help(lines, i):
            functional += 1
            continue
        if block and body in ("*", "/"):
            continue
        if in_annotation:
            functional += 1
            continue
        prose_lines.append(f"{path}: {raw.strip()}")
    return code, functional, len(prose_lines), prose_lines

def added_lines(base: str, path: str) -> list[str]:
    out = subprocess.run(["git", "diff", base, "--unified=0", "--", path],
                         capture_output=True, text=True).stdout
    return [l[1:] for l in out.splitlines() if l.startswith("+") and not l.startswith("+++")]

def untracked_paths() -> set[str]:
    return set(subprocess.run(["git", "ls-files", "--others", "--exclude-standard"],
                              capture_output=True, text=True).stdout.split())

def changed_paths(base: str) -> list[str]:
    tracked = subprocess.run(["git", "diff", base, "--name-only", "--diff-filter=d"],
                             capture_output=True, text=True).stdout.split()
    return sorted(set(tracked) | untracked_paths())

def whole_tree_paths() -> list[str]:
    return subprocess.run(["git", "ls-files"], capture_output=True, text=True).stdout.split()

def read_lines(path: str) -> list[str]:
    try:
        return Path(path).read_text(errors="replace").splitlines()
    except OSError:
        return []

def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="HEAD",
                    help="git ref to diff against (default HEAD: staged + unstaged)")
    ap.add_argument("--all", action="store_true", help="score every tracked file, not a diff")
    ap.add_argument("--threshold", type=float, default=DEFAULT_THRESHOLD,
                    help=f"max prose%% of code (default {DEFAULT_THRESHOLD})")
    ap.add_argument("--min-allowance", type=int, default=MIN_ALLOWANCE,
                    help=f"prose lines always allowed, whatever the ratio (default {MIN_ALLOWANCE})")
    ap.add_argument("--show", action="store_true", help="print every prose comment line")
    ap.add_argument("--json", action="store_true")
    ap.add_argument("paths", nargs="*", help="limit to these paths")
    args = ap.parse_args()

    if args.all:
        paths, new_files = whole_tree_paths(), set()
    else:
        if subprocess.run(["git", "rev-parse", "--verify", "--quiet", args.base],
                          capture_output=True).returncode != 0:
            print(f"cannot resolve --base {args.base!r}", file=sys.stderr)
            return 2
        paths, new_files = changed_paths(args.base), untracked_paths()
    if args.paths:
        wanted = tuple(args.paths)
        paths = [p for p in paths if p.startswith(wanted)]

    rows = []
    prose_all: list[str] = []
    noncode = 0
    noncode_files = 0
    for p in paths:
        whole = args.all or p in new_files
        if not is_code_file(p):
            lines = read_lines(p) if whole else added_lines(args.base, p)
            n = len([l for l in lines if l.strip()])
            if n:
                noncode += n
                noncode_files += 1
            continue
        lines = read_lines(p) if whole else added_lines(args.base, p)
        code, func, prose, prose_lines = classify(lines, p)
        if code or func or prose:
            rows.append((p, code, func, prose))
            prose_all += prose_lines

    tot_code = sum(r[1] for r in rows)
    tot_func = sum(r[2] for r in rows)
    tot_prose = sum(r[3] for r in rows)
    pct = (tot_prose / tot_code * 100) if tot_code else 0.0
    allowance = max(args.min_allowance, int(tot_code * args.threshold / 100))
    ok = tot_prose <= allowance

    if args.json:
        import json
        print(json.dumps({
            "code": tot_code, "functional": tot_func, "prose": tot_prose,
            "prose_pct_of_code": round(pct, 2), "noncode_lines": noncode,
            "noncode_files": noncode_files, "threshold": args.threshold,
            "allowance": allowance, "pass": ok,
            "files": [{"path": p, "code": c, "functional": f, "prose": s} for p, c, f, s in rows],
        }, indent=2))
        return 0 if ok else 1

    print(f"{'file':58} {'code':>6} {'func':>6} {'prose':>6} {'prose%':>7}")
    print("-" * 86)
    for p, c, f, s in sorted(rows, key=lambda r: -r[3]):
        share = f"{s / c * 100:6.1f}%" if c else "      -"
        print(f"{p[-58:]:58} {c:6} {f:6} {s:6} {share:>7}")
    print("-" * 86)
    print(f"{'TOTAL':58} {tot_code:6} {tot_func:6} {tot_prose:6} {pct:6.1f}%")
    if noncode:
        print(f"\nnon-code changes: {noncode} lines across {noncode_files} files (docs, stubs, "
              f"generated artifacts — not scored)")

    if args.show and prose_all:
        print(f"\nprose comment lines ({len(prose_all)}):")
        for line in prose_all:
            print(f"  {line}")

    print()
    if tot_code == 0:
        print("no code changed — nothing to score")
        return 0
    if ok:
        print(f"✓ prose {tot_prose} lines, {pct:.1f}% of code "
              f"(threshold {args.threshold:.0f}%, allowance {allowance})")
        return 0
    print(f"✗ prose {tot_prose} lines, {pct:.1f}% of code: over the allowance of {allowance} "
          f"({args.threshold:.0f}% of {tot_code} code lines, floor {args.min_allowance}).")
    print("  Delete, don't shorten. A comment earns its place only when it names a")
    print("  constraint invisible at the call site. Re-run with --show to read them all.")
    return 1

if __name__ == "__main__":
    sys.exit(main())
