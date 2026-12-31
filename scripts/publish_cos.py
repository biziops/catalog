#!/usr/bin/env python3
"""Publish static/ to the COS bucket behind catalog.re8ch.com and purge EdgeOne."""

import argparse
import json
import mimetypes
import os
import re
import subprocess
from pathlib import Path

from qcloud_cos import CosConfig, CosS3Client

# Provider configuration files: EdgeOne applies headers and redirects through
# its own rules, so they are not served as content.
SKIP = {"_headers", "_redirects"}
COS_ORIGIN = re.compile(r"^(?P<bucket>[a-z0-9-]+-\d+)\.cos(?:-website)?\.(?P<region>[a-z0-9-]+)\.myqcloud\.com$")


def tccli(profile: str, action: str, **params) -> dict:
    args = ["tccli", "teo", action]
    # An explicit profile overrides Tencent Cloud's environment credentials.
    # CI supplies short-lived credentials through the environment; local
    # operators can still use their configured profile.
    if not (os.environ.get("TENCENTCLOUD_SECRET_ID") and os.environ.get("TENCENTCLOUD_SECRET_KEY")):
        args += ["--profile", profile]
    for name, value in params.items():
        args += [f"--{name}", value if isinstance(value, str) else json.dumps(value)]
    return json.loads(subprocess.run(args, check=True, capture_output=True, text=True).stdout)


def edge_origin(profile: str, domain: str) -> tuple[str, str, str]:
    zone_name = ".".join(domain.split(".")[-2:])
    zones = tccli(profile, "DescribeZones", Filters=[{"Name": "zone-name", "Values": [zone_name]}]).get("Zones") or []
    if not zones:
        raise SystemExit(f"no EdgeOne zone named {zone_name}")
    zone_id = zones[0]["ZoneId"]
    domains = tccli(profile, "DescribeAccelerationDomains", ZoneId=zone_id, Filters=[{"Name": "domain-name", "Values": [domain]}]).get("AccelerationDomains") or []
    if not domains:
        raise SystemExit(f"{domain} is not an EdgeOne acceleration domain in {zone_name}")
    origin = (domains[0].get("OriginDetail") or {}).get("Origin", "")
    match = COS_ORIGIN.match(origin)
    if not match:
        raise SystemExit(f"{domain} does not use a COS origin (origin: {origin or 'none'})")
    return zone_id, match["bucket"], match["region"]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--profile", default="default", help="tccli credential profile")
    parser.add_argument("--source", type=Path, default=Path(__file__).resolve().parents[1] / "static")
    parser.add_argument("--domain", default="catalog.re8ch.com")
    parser.add_argument("--max-removals", type=int, default=25, help="refuse to delete more stale objects than this")
    args = parser.parse_args()

    zone_id, bucket, region = edge_origin(args.profile, args.domain)
    print(f"{args.domain}: EdgeOne zone {zone_id}, COS origin {bucket} ({region})")

    secret_id = os.environ.get("TENCENT_COS_SECRET_ID", "")
    secret_key = os.environ.get("TENCENT_COS_SECRET_KEY", "")
    if bool(secret_id) != bool(secret_key):
        raise SystemExit("both COS credential environment variables are required")
    if secret_id:
        credentials = {"secretId": secret_id, "secretKey": secret_key}
    else:
        credentials = json.loads((Path.home() / ".tccli" / f"{args.profile}.credential").read_text())
    client = CosS3Client(CosConfig(Region=region, SecretId=credentials["secretId"], SecretKey=credentials["secretKey"], Token=credentials.get("token")))

    files = sorted(path for path in args.source.rglob("*") if path.is_file() and path.name not in SKIP and not any(part.startswith(".") for part in path.relative_to(args.source).parts))
    if not (args.source / "index.html").is_file():
        raise SystemExit("source must contain index.html")
    contents = {path.relative_to(args.source).as_posix(): path.read_bytes() for path in files}

    # Upload index.html last so it never references an asset not yet published.
    for key in sorted(contents, key=lambda name: name == "index.html"):
        content = contents[key]
        # Every release changes the versions index.html names, so browsers must ask each time.
        cache_control = "no-cache" if key == "index.html" else "public, max-age=3600, s-maxage=86400"
        client.put_object(Bucket=bucket, Key=key, Body=content, ContentType=mimetypes.guess_type(key)[0] or "application/octet-stream", CacheControl=cache_control)
        if client.get_object(Bucket=bucket, Key=key)["Body"].get_raw_stream().read() != content:
            raise RuntimeError(f"upload verification failed: {key}")
        print(f"published {key} ({len(content)} bytes)")

    existing, marker = set(), ""
    while True:
        page = client.list_objects(Bucket=bucket, Marker=marker, MaxKeys=1000)
        existing.update(item["Key"] for item in page.get("Contents", []))
        if page.get("IsTruncated") != "true":
            break
        marker = page.get("NextMarker", "")
        if not marker:
            raise RuntimeError("COS returned a truncated listing without a continuation marker")
    stale = sorted(existing - set(contents))
    # The origin is meant to hold this site alone; a long removal list means it does not.
    if len(stale) > args.max_removals:
        raise SystemExit(f"refusing to remove {len(stale)} objects from {bucket}; first: {stale[:10]}")
    for key in stale:
        client.delete_object(Bucket=bucket, Key=key)
        print(f"removed {key}")

    # Assets are edge-cached for a day and index.html names them without a
    # version, so clear the host's cache for the new files to reach visitors.
    task = tccli(args.profile, "CreatePurgeTask", ZoneId=zone_id, Type="purge_host", Targets=[args.domain])
    print(f"purged EdgeOne cache for {args.domain} (job {task.get('JobId', 'unknown')})")


if __name__ == "__main__":
    main()
