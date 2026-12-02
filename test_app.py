import tempfile
import threading
import unittest
from pathlib import Path
from types import ModuleType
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
            with patch.object(app, "LAB_DIR", root), \
                 patch.object(app, "_container_status", return_value={"r1": "running"}), \
                 patch.object(
                     app, "_run_kathara_exec",
                     return_value=type("Result", (), {"returncode": 0, "stdout": ""})(),
                 ):
                result = app.read_lab_state()
            self.assertEqual(result["source"], "kathara")
            self.assertEqual({node["name"] for node in result["nodes"]}, {"r1", "pc1"})
            self.assertEqual(len(result["links"]), 2)
            pc = next(node for node in result["nodes"] if node["name"] == "pc1")
            self.assertEqual(pc["ips"]["eth0"], "192.168.1.10/24")
            self.assertEqual(pc["ips"]["eth1"], "172.16.0.2")
            self.assertEqual(next(node for node in result["nodes"] if node["name"] == "r1")["status"], "running")

    def test_reads_live_addresses_for_running_devices(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            (root / "lab.conf").write_text("r1[0]=lan\npc1[0]=lan\n", encoding="utf-8")
            (root / "r1.startup").write_text("ip addr add 192.0.2.1/24 dev eth0\n", encoding="utf-8")
            result = type("Result", (), {
                "returncode": 0,
                "stdout": "2: eth0@if3 inet 198.51.100.1/24 brd 198.51.100.255 scope global eth0\n",
            })()
            with patch.object(app, "LAB_DIR", root), \
                 patch.object(app, "_container_status", return_value={"r1": "running"}), \
                 patch.object(app, "_run_kathara_exec", return_value=result) as run:
                state = app.read_lab_state()
        r1 = next(node for node in state["nodes"] if node["name"] == "r1")
        self.assertEqual(r1["ips"]["eth0"], "198.51.100.1/24")
        self.assertEqual(run.call_args.args, (
            "r1", ["ip", "-o", "-4", "addr", "show", "scope", "global"],
        ))

    def test_missing_lab_conf_returns_demo_state(self):
        with tempfile.TemporaryDirectory() as temp, patch.object(app, "LAB_DIR", Path(temp)):
            result = app.read_lab_state()
        self.assertEqual(result["source"], "demo")
        self.assertIn("lab.conf", result["error"])
        self.assertEqual(result["nodes"][0]["name"], "r1")

    def test_kathara_inventory_reports_running_device_status(self):
        output = """\
╔══════════════════════════════════════════════════════════════════════════════╗
║ LAB HASH               ║ USER    ║ DEVICE NAME ║ STATUS  ║ CPU % ║ MEM USAGE ║
╠════════════════════════╬═════════╬═════════════╬═════════╬═══════╬═══════════╣
║ abc123                 ║ kathara ║ r1          ║ running ║ 0.00% ║ 1 MB      ║
║ abc123                 ║ kathara ║ r2          ║ exited  ║ 0.00% ║ 0 B       ║
╚════════════════════════╩═════════╩═════════════╩═════════╩═══════╩═══════════╝
"""
        output_bytes = output.encode("utf-8")
        with tempfile.TemporaryDirectory() as temp, patch.object(app, "LAB_DIR", Path(temp)), \
             patch.object(app.shutil, "which", return_value="/usr/bin/kathara"), patch.object(
                 app.subprocess, "run",
                 return_value=type("Result", (), {"returncode": 0, "stdout": output_bytes})(),
             ) as run:
            result = app._container_status({"r1", "r2", "r3"})
        self.assertEqual(result, {"r1": "running", "r2": "exited"})
        self.assertEqual(run.call_args.args[0], ["/usr/bin/kathara", "linfo", "-d", str(Path(temp))])
        self.assertFalse(run.call_args.kwargs.get("text", False))

    def test_kathara_inventory_parses_truncated_ascii_table(self):
        output = (
            "+-------------------+\n"
            "| ID | NAME | STA… |\n"
            "|----+------+------|\n"
            "| abc… | r1 | run… |\n"
            "+-------------------+\n"
        ).encode("cp1252")
        with tempfile.TemporaryDirectory() as temp, patch.object(app, "LAB_DIR", Path(temp)), \
             patch.object(app.shutil, "which", return_value="/usr/bin/kathara"), patch.object(
                 app.subprocess, "run",
                 return_value=type("Result", (), {"returncode": 0, "stdout": output})(),
             ):
            self.assertEqual(app._container_status({"r1"}), {"r1": "running"})

    def test_kathara_inventory_handles_missing_command_output(self):
        with tempfile.TemporaryDirectory() as temp, patch.object(app, "LAB_DIR", Path(temp)), \
             patch.object(app.shutil, "which", return_value="/usr/bin/kathara"), patch.object(
                 app.subprocess, "run",
                 return_value=type("Result", (), {"returncode": 0, "stdout": None})(),
             ):
            self.assertEqual(app._container_status({"r1"}), {})

    def test_ping_runs_from_source_to_live_target_ipv4(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            (root / "lab.conf").write_text("r1[0]=lan\npc1[0]=lan\n", encoding="utf-8")
            address_result = type("Result", (), {
                "returncode": 0,
                "stdout": "2: eth0 inet 192.0.2.15/24 brd 192.0.2.255 scope global eth0\n",
                "stderr": "",
            })()
            ping_result = type("Result", (), {
                "returncode": 0,
                "stdout": "1 packets transmitted, 1 received",
                "stderr": "",
            })()
            with patch.object(app, "LAB_DIR", root), patch.object(
                app, "_run_kathara_exec", side_effect=[address_result, ping_result],
            ) as run:
                result = app.test_ping("r1", "pc1")
        self.assertTrue(result["reachable"])
        self.assertEqual(result["results"][0]["address"], "192.0.2.15")
        self.assertEqual(run.call_args_list[0].args, ("pc1", ["ip", "-o", "-4", "addr", "show", "scope", "global"]))
        self.assertEqual(run.call_args_list[1].args, ("r1", ["ping", "-n", "-c", "1", "-W", "2", "192.0.2.15"]))

    def test_ping_rejects_same_device_and_missing_lab_machine(self):
        with tempfile.TemporaryDirectory() as temp, patch.object(app, "LAB_DIR", Path(temp)):
            (Path(temp) / "lab.conf").write_text("r1[0]=lan\n", encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "különböző gép"):
                app.test_ping("r1", "r1")
            with self.assertRaisesRegex(ValueError, "nem szerepel"):
                app.test_ping("r1", "missing")

    def test_handler_swallows_client_disconnect_while_writing(self):
        handler = object.__new__(app.Handler)

        class BrokenWriter:
            def write(self, _content):
                raise BrokenPipeError()

        handler.wfile = BrokenWriter()
        handler._write_body(b"response")

    def test_windows_connect_uses_pseudoterminal_for_interactive_shell(self):
        class FakePtyProcess:
            instance = None

            def __init__(self):
                self.output = ["Kathará shell ready"]
                self.finished = threading.Event()
                self.written = []
                self.closed = False

            @classmethod
            def spawn(cls, argv, cwd):
                cls.instance = cls()
                cls.instance.argv = argv
                cls.instance.cwd = cwd
                return cls.instance

            def read(self, _size):
                if self.output:
                    return self.output.pop(0)
                self.finished.set()
                raise EOFError()

            def isalive(self):
                return not self.finished.is_set()

            def write(self, data):
                self.written.append(data)

            def close(self, force=False):
                self.closed = True
                self.finished.set()

        fake_winpty = ModuleType("winpty")
        fake_winpty.PtyProcess = FakePtyProcess
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            (root / "lab.conf").write_text("r1[0]=lan\n", encoding="utf-8")
            with patch.object(app, "_IS_WINDOWS", True), patch.object(app, "LAB_DIR", root), \
                 patch.object(app.shutil, "which", return_value="C:\\Kathara\\kathara.exe"), \
                 patch.dict("sys.modules", {"winpty": fake_winpty}), patch.dict(app._PTY_SESSIONS, {}, clear=True):
                session_id = app.start_connect("r1")
                process = FakePtyProcess.instance
                self.assertTrue(app._PTY_SESSIONS[session_id]["reader_done"].wait(timeout=1))
                app.write_connect_input(session_id, "ip addr\r")
                output, exited = app.read_connect_output(session_id)
        self.assertEqual(process.argv, [
            "C:\\Kathara\\kathara.exe", "connect", "-d", str(root), "r1",
        ])
        self.assertEqual(process.cwd, str(root))
        self.assertEqual(process.written, ["ip addr\r"])
        self.assertEqual(output, "Kathará shell ready")
        self.assertTrue(exited)
        self.assertTrue(process.closed)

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
            errors="replace",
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
            self.assertEqual(run.call_args.kwargs["errors"], "replace")
            self.assertEqual(log.read_text(encoding="utf-8"), "r1 > udhcpc -i eth2\n")


if __name__ == "__main__":
    unittest.main()
