import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import app


class LabStateTests(unittest.TestCase):
    def test_reads_machines_links_and_startup_addresses(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            (root / "lab.conf").write_text("r1[0]=lan\npc1[0]=lan\npc1[1]=wan\n", encoding="utf-8")
            (root / "pc1.startup").write_text(
                "ip addr add 192.168.1.10/24 dev eth0\nifconfig eth1 172.16.0.2\n",
                encoding="utf-8",
            )
            with patch.object(app, "LAB_DIR", root), patch.object(app, "_container_status", return_value={"r1": "running"}):
                result = app.read_lab_state()
            self.assertEqual(result["source"], "kathara")
            self.assertEqual({node["name"] for node in result["nodes"]}, {"r1", "pc1"})
            self.assertEqual(len(result["links"]), 2)
            pc = next(node for node in result["nodes"] if node["name"] == "pc1")
            self.assertEqual(pc["ips"]["eth0"], "192.168.1.10/24")
            self.assertEqual(pc["ips"]["eth1"], "172.16.0.2")
            self.assertEqual(next(node for node in result["nodes"] if node["name"] == "r1")["status"], "running")

    def test_missing_lab_conf_returns_demo_state(self):
        with tempfile.TemporaryDirectory() as temp, patch.object(app, "LAB_DIR", Path(temp)):
            result = app.read_lab_state()
        self.assertEqual(result["source"], "demo")
        self.assertIn("lab.conf", result["error"])
        self.assertEqual(result["nodes"][0]["name"], "r1")

    def test_docker_inventory_command_is_read_only(self):
        with patch.object(app.shutil, "which", return_value="/usr/bin/docker"), patch.object(
            app.subprocess, "run",
            return_value=type("Result", (), {"returncode": 0, "stdout": json.dumps({"Names": "lab_r1_1", "State": "running"})})(),
        ) as run:
            result = app._container_status({"r1"}, "lab")
        self.assertEqual(result, {"r1": "running"})
        self.assertEqual(run.call_args.args[0][:3], ["docker", "ps", "-a"])


if __name__ == "__main__":
    unittest.main()
