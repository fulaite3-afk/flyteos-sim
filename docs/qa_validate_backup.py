# -*- coding: utf-8 -*-
"""Independent remote-backup validation via GitHub API (v2.0 rescue).

Token is supplied via environment variable FLYTEOS_TOKEN, never stored here.
All assertions are programmatic string comparisons - no eyeballing.
"""
import base64
import json
import os
import sys
import urllib.request
import urllib.error

REPO = "fulaite3-afk/flyteos-sim"
API = f"https://api.github.com/repos/{REPO}"
EXPECTED_SHORT_SHA = "3edd8f6"
CLAIMED_BRANCH = "backup/v2.0-rescue-20261202"
CLAIMED_TAG = "v2.0-rescue-20261202"
EXPECTED_ADD = 7325
EXPECTED_DEL = 373
MAIN_EXPECTED_SHORT = "c0c10e8"

TOKEN = os.environ.get("FLYTEOS_TOKEN")
if not TOKEN:
    print("FATAL: FLYTEOS_TOKEN env var not set")
    sys.exit(2)

results = []


def api(path):
    req = urllib.request.Request(
        API + path,
        headers={
            "Authorization": "token " + TOKEN,
            "Accept": "application/vnd.github+json",
            "User-Agent": "independent-qa-validator",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.status, json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read().decode("utf-8") or "{}")


def record(name, ok, detail):
    results.append((name, "PASS" if ok else "FAIL", detail))
    print(f"[{'PASS' if ok else 'FAIL'}] {name}: {detail}")


# --- V1: backup branch exists and HEAD starts with 3edd8f6 ---
st, br = api(f"/branches/{CLAIMED_BRANCH}")
v1_ok = False
v1_detail = f"HTTP {st}"
if st == 200:
    head = br.get("commit", {}).get("sha", "")
    v1_ok = head.startswith(EXPECTED_SHORT_SHA)
    v1_detail = f"branch exists; HEAD sha={head[:12]}... starts_with_{EXPECTED_SHORT_SHA}={v1_ok}"
record("V1 branch exists & HEAD sha", v1_ok, v1_detail)
branch_head = br.get("commit", {}).get("sha", "") if st == 200 else ""

# --- V2: tag exists, resolves (annotated) to commit 3edd8f6 ---
st, tag = api(f"/git/ref/tags/{CLAIMED_TAG}")
v2_ok = False
v2_detail = f"HTTP {st}"
tag_commit = ""
if st == 200:
    obj = tag.get("object", {})
    if obj.get("type") == "tag":
        st2, tobj = api(f"/git/tags/{obj['sha']}")
        if st2 == 200:
            tag_commit = tobj.get("object", {}).get("sha", "")
            msg = (tobj.get("message") or "")[:60].replace("\n", " ")
            v2_ok = tag_commit.startswith(EXPECTED_SHORT_SHA)
            v2_detail = (
                f"annotated tag -> commit sha={tag_commit[:12]}... "
                f"matches={v2_ok}; tag message={msg!r}"
            )
    elif obj.get("type") == "commit":
        tag_commit = obj.get("sha", "")
        v2_ok = tag_commit.startswith(EXPECTED_SHORT_SHA)
        v2_detail = f"lightweight tag -> commit sha={tag_commit[:12]}... matches={v2_ok}"
record("V2 tag exists & points to rescue commit", v2_ok, v2_detail)

# --- V3 & V4 & V5: commit details, stats, files, secret scan ---
st, com = api(f"/commits/{branch_head or EXPECTED_SHORT_SHA}")
v3_ok = False
v3_detail = f"HTTP {st}"
garbage_hits = []
secret_hits = []
files_list = []
if st == 200:
    stats = com.get("stats", {})
    add, dele = stats.get("additions", -1), stats.get("deletions", -1)
    files_list = [f.get("filename", "") for f in com.get("files", [])]
    stats_ok = abs(add - EXPECTED_ADD) <= 60 and abs(dele - EXPECTED_DEL) <= 60
    v3_ok = stats_ok
    v3_detail = f"additions={add} (claim {EXPECTED_ADD}), deletions={dele} (claim {EXPECTED_DEL})"
record("V3 commit stats match claim", v3_ok, v3_detail)

    # V4 garbage-file scan (whitelist legit CJK doc names; only flag mojibake U+FFFD)
GARBAGE_PATTERNS = [
    "issue2_", "check_", "analyze_", "parse_", "token_verify.json",
    "test_output.txt", "debug_init.js", "bench_noise.js", "demo_verify.js",
    "diagnostic", "minimal_test.html", "terrain_worker.js", ".workbuddy/",
]
for fn in files_list:
    low = fn.lower()
    for pat in GARBAGE_PATTERNS:
        if pat in low:
            garbage_hits.append((fn, pat))
    if "\ufffd" in fn:  # mojibake signature only, not legit CJK filenames
        garbage_hits.append((fn, "mojibake"))
v4_ok = len(garbage_hits) == 0 and len(files_list) > 0
record(
    "V4 no debug/garbage files in commit",
    v4_ok,
    f"{len(files_list)} files; hits={garbage_hits if garbage_hits else 'none'}",
)

    # V5 secret scan over full JSON payload + patch bodies
payload = json.dumps(com, ensure_ascii=False)
for pat in ["ghp_", "x-access-token", "github_pat_"]:
    if pat in payload:
        secret_hits.append(pat)
    # also scan commit message explicitly (already inside payload, but be explicit)
msg_txt = com.get("commit", {}).get("message", "")
for pat in ["ghp_", "x-access-token", "github_pat_"]:
    if pat in msg_txt:
        secret_hits.append("commit-message:" + pat)
v5_ok = len(secret_hits) == 0
record("V5 no token/secret leakage in commit payload", v5_ok,
       f"scan over {len(payload)} bytes JSON+patches; hits={secret_hits if secret_hits else 'none'}")

# --- V6: main branch untouched (HEAD still c0c10e8) ---
st, main = api("/commits/main")
v6_ok = False
v6_detail = f"HTTP {st}"
main_sha = ""
if st == 200:
    main_sha = main.get("sha", "")
    v6_ok = main_sha.startswith(MAIN_EXPECTED_SHORT) and main_sha != branch_head
    v6_detail = f"main HEAD sha={main_sha[:12]}... untouched={v6_ok}"
record("V6 main branch not polluted", v6_ok, v6_detail)

# --- V7: sample core file readable from remote branch, non-empty ---
SAMPLE = "/contents/src/buoyancy/buoyancy_planner.cpp"
st, blob = api(f"{SAMPLE}?ref={CLAIMED_BRANCH}")
v7_ok = False
v7_detail = f"HTTP {st}"
if st == 200:
    raw = base64.b64decode(blob.get("content", "").replace("\n", ""))
    text = raw.decode("utf-8", errors="replace")
    lines = [ln for ln in text.splitlines() if ln.strip()]
    v7_ok = len(lines) > 0
    v7_detail = f"file size={blob.get('size')}B, decoded non-empty lines={len(lines)}"
record("V7 core source readable from remote branch", v7_ok, v7_detail)

# --- Extra: sanity that fetches were really authenticated/authorized ---
st, who = api("/../user") if False else (None, None)
# use root user endpoint
req_url = "https://api.github.com/user"
r = urllib.request.Request(req_url, headers={"Authorization": "token " + TOKEN, "User-Agent": "independent-qa-validator"})
try:
    with urllib.request.urlopen(r, timeout=30) as rr:
        u = json.loads(rr.read().decode("utf-8"))
    print(f"[INFO] authenticated as: {u.get('login')} (token valid)")
except urllib.error.HTTPError as e:
    print(f"[WARN] /user check HTTP {e.code}")

print("\n=== FILE LIST ===")
for i, fn in enumerate(files_list, 1):
    print(f"{i:3d}. {fn}")
print(f"total files: {len(files_list)}")

fails = [r for r in results if r[1] == "FAIL"]
print(f"\n=== SUMMARY: {len(results)} checks, {len(results)-len(fails)} PASS, {len(fails)} FAIL ===")
sys.exit(1 if fails else 0)
