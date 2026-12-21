import unittest

from scripts.usage_preview import preview


def edge(service, kind="requires"):
    return {"dependencyServiceRef": service, "relationship": kind}


class UsagePreview(unittest.TestCase):
    def setUp(self):
        self.plan = {
            "serviceRef": "app", "clusterServiceRef": "compute", "eventIds": ["1", "2", "3"],
            "dependencies": {"app": [edge("db"), edge("cache", "bundles"), edge("extra", "recommends")],
                             "db": [edge("disk")], "cache": [edge("disk")], "disk": [], "compute": []}}
        self.items = [
            dict(eventId="1", serviceRef="compute", meterCode="cpu", creditsAmount=12, status="settled"),
            dict(eventId="2", serviceRef="disk", meterCode="gbh", creditsAmount=9, status="rated"),
            dict(eventId="3", serviceRef="app", meterCode="exports", creditsAmount=7, status="refunded")]

    def test_diamond_replay_and_shared_cluster(self):
        self.items.extend([self.items[1], dict(self.items[0], eventId="another-project")])
        result = preview(self.plan, {"items": self.items})
        self.assertEqual(result["eventCount"], 3)
        self.assertEqual(result["creditsByStatus"], {
            "cluster": {"compute": {"cpu": {"settled": 12}}},
            "dependency": {"disk": {"gbh": {"rated": 9}}},
            "service": {"app": {"exports": {"refunded": 7}}}})

    def test_reject_incomplete_ambiguous_and_unrelated(self):
        for items in (self.items[:-1], self.items + [dict(self.items[0], creditsAmount=13)],
                      self.items[:-1] + [dict(self.items[2], serviceRef="extra")]):
            with self.assertRaises(ValueError):
                preview(self.plan, {"items": items})

    def test_cycle(self):
        self.plan["dependencies"]["disk"].append(edge("app"))
        with self.assertRaisesRegex(ValueError, "cycle"):
            preview(self.plan, {"items": self.items})
