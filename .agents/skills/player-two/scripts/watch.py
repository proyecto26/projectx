#!/usr/bin/env python3
"""Read-only GitHub change detector. A digest carries no authorization."""
import argparse
import hashlib
import json
import re
import subprocess
import sys
import time


def gh(args, deadline):
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise TimeoutError
    result = subprocess.run(["gh", *args], capture_output=True, check=True,
                            timeout=min(remaining, 20))
    return json.loads(result.stdout)


def snapshot(repo, number, is_pr, deadline):
    def pages(endpoint):
        data = gh(["api", "--method", "GET", "--paginate", "--slurp",
                   f"repos/{repo}/{endpoint}?per_page=100"], deadline)
        return [entry for page in data for entry in page]

    fields = "id,title,body,state,updatedAt,labels,assignees"
    kind = "pr" if is_pr else "issue"
    if is_pr:
        fields += (",baseRefName,baseRefOid,headRefName,headRefOid,isDraft,"
                   "reviewDecision,statusCheckRollup,mergedAt")
    obj = gh([kind, "view", str(number), "--repo", repo, "--json", fields], deadline)
    if not obj.get("id") or not obj.get("state") or (is_pr and not obj.get("headRefOid")):
        raise ValueError("incomplete response")
    data = [repo, kind, number, obj, pages(f"issues/{number}/comments")]
    if is_pr:
        data += [pages(f"pulls/{number}/reviews"), pages(f"pulls/{number}/comments")]
    digest = hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()
    return dict(digest=digest, state=obj["state"], head=obj.get("headRefOid"))


def watch(repo, number, is_pr, since, seconds):
    deadline = time.monotonic() + seconds
    last = None
    while True:
        try:
            last = snapshot(repo, number, is_pr, deadline)
        except (TimeoutError, subprocess.TimeoutExpired):
            if last is None or time.monotonic() < deadline:
                raise
            return dict(last, event="timeout")
        if last["state"] != "OPEN":
            return dict(last, event="terminal")
        if since is None or last["digest"] != since:
            return dict(last, event="snapshot" if since is None else "changed")
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            return dict(last, event="timeout")
        time.sleep(min(30, remaining))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repo", help="OWNER/REPO")
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--pr", type=int)
    target.add_argument("--issue", type=int)
    parser.add_argument("--since", help="Digest of a snapshot you already inspected")
    parser.add_argument("--seconds", type=int, default=1800, help="Remaining budget (1..1800)")
    args = parser.parse_args()
    if not re.fullmatch(r"[\w-]+/[\w.-]+", args.repo, re.ASCII) or args.repo.split("/")[1] in (".", ".."):
        parser.error("Expected OWNER/REPO")
    number = args.pr if args.pr is not None else args.issue
    if number < 1 or not 1 <= args.seconds <= 1800:
        parser.error("Use a positive issue or PR number and 1..1800 seconds")
    if args.since is not None and not re.fullmatch("[0-9a-f]{64}", args.since):
        parser.error("Expected a SHA-256 snapshot digest")
    try:
        print(json.dumps(watch(args.repo, number, args.pr is not None, args.since, args.seconds)))
    except (subprocess.SubprocessError, OSError, ValueError, TypeError, AttributeError):
        print("Snapshot failed. Check GitHub access, CLI, network and time budget.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
