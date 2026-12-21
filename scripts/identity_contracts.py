#!/usr/bin/env python3
"""Pin the identity-gitops contract inventory the Catalog closure check reads.

contracts/upstream/identity-gitops.json is a projection of identity-gitops api/contracts.json
at one commit: each contract's id, source, source SHA-256, server and operations. The Go
closure test (internal/contract) reads only this file, so it runs offline and every change
to the upstream boundary shows up as a reviewed diff here.

  python3 scripts/identity_contracts.py pin [COMMIT]   # rewrite the pin (default: main)
  python3 scripts/identity_contracts.py check          # CI: the pin equals upstream at its commit
"""
import json
import os
import sys
import urllib.request

REPO = "biziops/identity-gitops"
HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PIN = os.path.join(HERE, "contracts", "upstream", "identity-gitops.json")


def get(url):
    request = urllib.request.Request(url, headers={"Accept": "application/vnd.github+json", "User-Agent": "catalog-contract-check"})
    token = os.environ.get("GITHUB_TOKEN")
    if token and url.startswith("https://api.github.com/"):
        request.add_header("Authorization", "Bearer " + token)
    with urllib.request.urlopen(request, timeout=30) as response:
        return response.read()


def resolve(ref):
    return json.loads(get(f"https://api.github.com/repos/{REPO}/commits/{ref}"))["sha"]


def projection(commit):
    inventory = json.loads(get(f"https://raw.githubusercontent.com/{REPO}/{commit}/api/contracts.json"))
    contracts = []
    for c in inventory["contracts"]:
        contracts.append({
            "id": c["id"],
            "source": c["source"],
            "sha256": c["sha256"],
            "server": c["server"],
            "operations": [{"method": o["method"], "path": o["path"], "operationId": o["operationId"]} for o in c["operations"]],
        })
    return {"repository": REPO, "commit": commit, "inventory": "api/contracts.json", "contracts": contracts}


def dump(doc):
    return json.dumps(doc, ensure_ascii=False, indent=2) + "\n"


def main(argv):
    if len(argv) >= 2 and argv[1] == "pin":
        commit = resolve(argv[2] if len(argv) > 2 else "main")
        with open(PIN, "w", encoding="utf-8") as f:
            f.write(dump(projection(commit)))
        print(f"pinned {REPO}@{commit}")
        return 0
    if len(argv) == 2 and argv[1] == "check":
        with open(PIN, encoding="utf-8") as f:
            pinned = f.read()
        commit = json.loads(pinned)["commit"]
        if dump(projection(commit)) != pinned:
            print(f"{PIN} does not match {REPO}@{commit}; run: python3 scripts/identity_contracts.py pin {commit}")
            return 1
        head = resolve("main")
        if head != commit:
            ahead = projection(head)
            if dump(dict(ahead, commit=commit)) != pinned:
                print(f"::notice::identity-gitops main ({head[:12]}) changed api/contracts.json since the pin ({commit[:12]}); "
                      "run `python3 scripts/identity_contracts.py pin` and the closure test to take it.")
        print(f"pin matches {REPO}@{commit}")
        return 0
    print(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv))
