# -*- coding: utf-8 -*-
"""Follow-up forensic checks for V4/V6 findings. Token via FLYTEOS_TOKEN env."""
import json, os, sys, urllib.request, urllib.error

REPO = "fulaite3-afk/flyteos-sim"
API = f"https://api.github.com/repos/{REPO}"
TOKEN = os.environ["FLYTEOS_TOKEN"]
H = {"Authorization": "token " + TOKEN, "Accept": "application/vnd.github+json",
     "User-Agent": "independent-qa-validator"}

def api(path):
    req = urllib.request.Request(API + path, headers=H)
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.status, json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read().decode("utf-8") or "{}")

print("--- recent commits on main (sha | date | message | author) ---")
st, cs = api("/commits?sha=main&per_page=10")
for c in (cs if st == 200 else []):
    print(f"{c['sha'][:12]} | {c['commit']['author']['date']} | "
          f"{c['commit']['message'].splitlines()[0][:70]} | {c['commit']['author']['name']}")

print("\n--- does main history contain rescue commit 3edd8f6? ---")
if st == 200:
    shas = [c["sha"] for c in cs]
    contains = any(s.startswith("3edd8f6") for s in shas)
    print(f"3edd8f6 in last {len(cs)} commits of main: {contains}")
    print(f"main HEAD full sha: {cs[0]['sha']}")

print("\n--- what is 0d965b4 (main HEAD)? files & stats ---")
if st == 200:
    head = cs[0]["sha"]
    st2, c2 = api(f"/commits/{head}")
    if st2 == 200:
        print(f"message: {c2['commit']['message'].splitlines()[0]}")
        print(f"parents: {[p['sha'][:12] for p in c2['parents']]}")
        print(f"stats: {c2.get('stats')}")
        for f in c2.get("files", [])[:20]:
            print(f"  file: {f['status']:8s} {f['filename']}")

print("\n--- compare c0c10e8...main (is main strictly ahead, or diverged?) ---")
st3, cmp3 = api("/compare/c0c10e83c61fc8e411b2762374a6c16e8cb575fb...main")
if st3 == 200:
    print(f"status={cmp3.get('status')}, ahead_by={cmp3.get('ahead_by')}, behind_by={cmp3.get('behind_by')}")
    print(f"commits between: {[c['sha'][:8] + ' ' + c['commit']['message'].splitlines()[0][:50] for c in cmp3.get('commits', [])]}")
else:
    print(f"compare HTTP {st3}: {cmp3}")

print("\n--- V4 recheck: mojibake vs legit CJK filenames ---")
st4, c4 = api("/commits/3edd8f637ea27012ab6922fa6be0dfe42bd07ebd")
if st4 == 200:
    bad = []
    patterns = ["issue2_", "check_", "analyze_", "parse_", "token_verify.json",
                "test_output.txt", "debug_init.js", "bench_noise.js", "demo_verify.js",
                "diagnostic", "minimal_test.html", "terrain_worker.js", ".workbuddy"]
    for f in c4.get("files", []):
        fn = f["filename"]
        # mojibake signature: U+FFFD replacement char in the name
        if "\ufffd" in fn:
            bad.append((fn, "replacement-char"))
        for p in patterns:
            if p in fn.lower():
                bad.append((fn, p))
    print(f"mojibake/pattern hits: {bad if bad else 'NONE'}")
    cjk_files = [f["filename"] for f in c4.get("files", []) if any(ord(ch) > 0x4E00 for ch in f["filename"])]
    print(f"CJK-named files (inspect if legit docs): {cjk_files}")
else:
    print(f"commit fetch HTTP {st4}")
