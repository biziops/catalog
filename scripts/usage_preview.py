"""Read-only attribution of already rated Catalog events for one deployment."""
import json
import sys
from decimal import Decimal


def preview(plan, usage):
    root = plan["serviceRef"]
    cluster = plan["clusterServiceRef"]
    graph = plan["dependencies"]
    wanted = plan["eventIds"]
    if not isinstance(wanted, list) or not all(isinstance(x, str) and x for x in wanted):
        raise ValueError("expected deployment event IDs")
    wanted = set(wanted)
    visiting, done = set(), set()

    def visit(service):
        if service in visiting:
            raise ValueError("dependency cycle")
        if service in done:
            return
        visiting.add(service)
        for edge in graph[service]:
            relationship = edge["relationship"]
            if relationship in ("requires", "bundles"):
                visit(edge["dependencyServiceRef"])
            elif relationship != "recommends":
                raise ValueError("unknown relationship")
        visiting.remove(service)
        done.add(service)

    if not root or not cluster or cluster == root:
        raise ValueError("distinct service and cluster bindings required")
    visit(root)
    visit(cluster)
    seen = {}
    totals = {"cluster": {}, "dependency": {}, "service": {}}
    for item in usage["items"]:
        key = item["eventId"]
        if key not in wanted:
            continue
        if key in seen:
            if seen[key] != item:
                raise ValueError("conflicting event replay")
            continue
        seen[key] = item
        service = item["serviceRef"]
        if service not in done:
            raise ValueError("event outside bound service graph")
        amount = item["creditsAmount"]
        if type(amount) is not int or amount < 0:
            raise ValueError("invalid credits")
        status = item["status"]
        if status not in ("rated", "settled", "failed", "refunded"):
            raise ValueError("unknown rating status")
        layer = "cluster" if service == cluster else "service" if service == root else "dependency"
        meter = totals[layer].setdefault(service, {}).setdefault(item["meterCode"], {})
        meter[status] = meter.get(status, 0) + amount
    if wanted != seen.keys():
        raise ValueError("incomplete deployment usage")
    return {"serviceRef": root, "eventCount": len(seen), "creditsByStatus": totals}


if __name__ == "__main__":
    with open(sys.argv[1], encoding="utf-8") as source:
        print(json.dumps(preview(json.load(source), json.load(sys.stdin, parse_float=Decimal)),
                         sort_keys=True))
