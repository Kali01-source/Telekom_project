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

    def test_start_lab_uses_configured_lab_directory(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            (root / "lab.conf").write_text("r1[0]=lan\n", encoding="utf-8")
            with patch.object(app, "LAB_DIR", root), \
                 patch.object(app.shutil, "which", return_value="/usr/bin/kathara"), \
                 patch.object(app.subprocess, "run", return_value=type("Result", (), {"returncode": 0})()) as run:
                app.start_lab()
            self.assertEqual(run.call_args.args[0], ["/usr/bin/kathara", "lstart", "-d", str(root)])
            self.assertFalse(run.call_args.kwargs.get("shell", False))

    def test_start_lab_skips_when_lab_conf_is_missing(self):
        with tempfile.TemporaryDirectory() as temp, patch.object(app, "LAB_DIR", Path(temp)), \
             patch.object(app.subprocess, "run") as run:
            app.start_lab()
        run.assert_not_called()

    def test_start_lab_surfaces_kathara_failure(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            (root / "lab.conf").write_text("r1[0]=lan\n", encoding="utf-8")
            with patch.object(app, "LAB_DIR", root), \
                 patch.object(app.shutil, "which", return_value="/usr/bin/kathara"), \
                 patch.object(app.subprocess, "run", return_value=type("Result", (), {"returncode": 1})()):
                with self.assertRaisesRegex(RuntimeError, "lstart sikertelen"):
                    app.start_lab()

    def test_wipe_uses_current_user_scope_and_runs_only_once(self):
        success = type("Result", (), {"returncode": 0, "stderr": "", "stdout": ""})()
        with patch.object(app, "_WIPE_COMPLETED", False), \
             patch.object(app.shutil, "which", return_value="/usr/bin/kathara"), \
             patch.object(app.subprocess, "run", return_value=success) as run:
            app.wipe_kathara()
            app.wipe_kathara()
        run.assert_called_once_with(
            ["/usr/bin/kathara", "wipe", "--force"],
            capture_output=True,
            text=True,
            timeout=120,
            check=False,
        )

    def test_wipe_surfaces_failure(self):
        failure = type("Result", (), {"returncode": 1, "stderr": "permission denied", "stdout": ""})()
        with patch.object(app, "_WIPE_COMPLETED", False), \
             patch.object(app.shutil, "which", return_value="/usr/bin/kathara"), \
             patch.object(app.subprocess, "run", return_value=failure):
            with self.assertRaisesRegex(RuntimeError, "permission denied"):
                app.wipe_kathara()

    def test_build_commands_is_allowlisted_and_checks_lab_machine(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            (root / "lab.conf").write_text("r1[0]=lan\n", encoding="utf-8")
            with patch.object(app, "LAB_DIR", root):
                machine, commands = app.build_commands("ipv4", {
                    "device": "r1", "interface": "eth2", "mode": "static", "address": "10.0.0.1/24",
                })
                self.assertEqual(machine, "r1")
                self.assertEqual(commands, [
                    ["ip", "link", "set", "dev", "eth2", "up"],
                    ["ip", "addr", "add", "10.0.0.1/24", "dev", "eth2"],
                ])
                with self.assertRaises(ValueError):
                    app.build_commands("arbitrary", {"device": "r1", "command": "touch /tmp/pwn"})
                with self.assertRaises(ValueError):
                    app.build_commands("ipv4", {"device": "r2", "interface": "eth0", "mode": "dhcp"})

    def test_execute_uses_kathara_exec_and_logs_without_timestamp(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            (root / "lab.conf").write_text("r1[0]=lan\n", encoding="utf-8")
            log = root / "commands.log"
            completed = type("Result", (), {"returncode": 0, "stderr": ""})()
            payload = {"device": "r1", "interface": "eth2", "mode": "dhcp"}
            with patch.object(app, "LAB_DIR", root), patch.object(app, "COMMAND_LOG", log), \
                 patch.object(app.shutil, "which", return_value="/usr/bin/kathara"), \
                 patch.object(app.subprocess, "run", return_value=completed) as run:
                result = app.execute_generated("ipv4", payload)
            self.assertTrue(result["ok"])
            self.assertEqual(run.call_args.args[0], [
                "/usr/bin/kathara", "exec", "-d", str(root), "r1", "--", "udhcpc", "-i", "eth2",
            ])
            self.assertFalse(run.call_args.kwargs.get("shell", False))
            self.assertEqual(log.read_text(encoding="utf-8"), "r1 > udhcpc -i eth2\n")


if __name__ == "__main__":
    unittest.main()
