#!/usr/bin/env python3
"""Tests for main.py's RPC surface, using the Python standard library only.
Run with: python3 tools/test_main_bridge.py

main.py imports Decky's `decky` module, which only exists inside Decky
Loader, so a minimal stand-in is installed in sys.modules first. No engine
process is started: the plugin's backend is replaced with a stub.
"""

from __future__ import annotations

import asyncio
import contextlib
import email.message
import hashlib
import importlib.util
import inspect
import io
import logging
import os
import re
import signal
import stat
import subprocess
import sys
import tempfile
import types
import unittest
import urllib.error
from unittest import mock
from pathlib import Path
from typing import Any

_decky = types.ModuleType("decky")
_decky.logger = logging.getLogger("test-decky")  # type: ignore[attr-defined]
_decky.DECKY_PLUGIN_DIR = "/nonexistent"  # type: ignore[attr-defined]


async def _emit(*_args: Any) -> None:
    return None


_decky.emit = _emit  # type: ignore[attr-defined]
sys.modules.setdefault("decky", _decky)

_SPEC = importlib.util.spec_from_file_location(
    "wowup_decky_main", Path(__file__).resolve().parent.parent / "main.py"
)
assert _SPEC and _SPEC.loader
main = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(main)


class StubBackend:
    """Records requests; answers with `result` or raises `error`."""

    def __init__(self, result: Any = None, error: Exception | None = None):
        self.result = result
        self.error = error
        self.calls: list[tuple[str, Any]] = []

    async def request(self, method: str, params: dict[str, Any] | None = None) -> Any:
        self.calls.append((method, params))
        if self.error is not None:
            raise self.error
        return self.result


def plugin_with(backend: StubBackend) -> Any:
    plugin = main.Plugin()
    plugin.backend = backend
    return plugin


@contextlib.contextmanager
def machine_name(machine: str):
    """Stubs `platform.machine()` around the block, for `_main`'s engine pick."""
    real_machine = main.platform.machine
    main.platform.machine = lambda: machine
    try:
        yield
    finally:
        main.platform.machine = real_machine


class RpcEnvelopeTests(unittest.TestCase):
    def test_result_passes_through(self) -> None:
        backend = StubBackend(result={"addons": []})
        out = asyncio.run(plugin_with(backend)._rpc("addons.list"))
        self.assertEqual(out, {"addons": []})
        self.assertEqual(backend.calls, [("addons.list", None)])

    def test_engine_error_is_returned_not_raised(self) -> None:
        backend = StubBackend(error=main.BackendError("not_found", "Addon not found"))
        out = asyncio.run(plugin_with(backend)._rpc("addons.update", {"addonId": "x"}))
        self.assertEqual(out, {"__error": {"code": "not_found", "message": "Addon not found"}})

    def test_get_status_reports_a_dead_engine(self) -> None:
        backend = StubBackend(error=main.BackendError("engine_unavailable", "gone"))
        out = asyncio.run(plugin_with(backend).get_status())
        self.assertEqual(out, {"ok": False, "code": "engine_unavailable", "message": "gone"})

    def test_get_status_merges_the_engine_status(self) -> None:
        backend = StubBackend(result={"backendVersion": "0.1.0", "protocolVersion": 1, "pid": 7})
        out = asyncio.run(plugin_with(backend).get_status())
        self.assertEqual(out, {"ok": True, "backendVersion": "0.1.0", "protocolVersion": 1, "pid": 7})


class EngineReplyTests(unittest.TestCase):
    """Replies read from the engine's stdout resolve their request."""

    def read_reply(self, line: bytes) -> Any:
        async def scenario() -> Any:
            backend = main.BackendProcess("/nonexistent")
            stdout = asyncio.StreamReader()
            stdout.feed_data(line + b"\n")
            stdout.feed_eof()
            backend.proc = types.SimpleNamespace(stdout=stdout, returncode=0)
            fut = asyncio.get_running_loop().create_future()
            backend._pending[1] = fut
            await backend._read_stdout()
            return await fut

        return asyncio.run(scenario())

    def test_a_null_result_resolves_the_request(self) -> None:
        self.assertIsNone(self.read_reply(b'{"id":1,"result":null}'))

    def test_a_result_resolves_the_request(self) -> None:
        self.assertEqual(self.read_reply(b'{"id":1,"result":{"ok":true}}'), {"ok": True})


class EngineExitTests(unittest.TestCase):
    """The frontend hears once that the engine ended by itself, so it stops
    showing a check the engine never finished (#519), and hears nothing when
    main.py stops the engine."""

    def run_engine(self, script: str, stop: bool) -> list[tuple[Any, ...]]:
        emitted: list[tuple[Any, ...]] = []

        async def emit(*args: Any) -> None:
            emitted.append(args)

        async def scenario() -> None:
            with tempfile.TemporaryDirectory() as tmp:
                engine = Path(tmp) / "engine"
                engine.write_text("#!/bin/sh\n" + script, encoding="utf-8")
                engine.chmod(0o755)
                backend = main.BackendProcess(str(engine))
                await backend.ensure_started()
                reader = backend._reader_task
                while not emitted:  # the engine's own event: it runs
                    await asyncio.sleep(0.01)
                if stop:
                    backend.stop()
                else:
                    backend.proc.kill()
                await asyncio.wait([reader], timeout=5)
                self.assertTrue(reader.done())

        with (
            mock.patch.object(_decky, "emit", emit),
            mock.patch.object(_decky, "DECKY_USER_HOME", "/nonexistent", create=True),
            mock.patch.object(main.os, "makedirs"),
        ):
            asyncio.run(asyncio.wait_for(scenario(), 20))
        return emitted

    CHECKING = 'echo \'{"event":"addons.checking","params":{}}\'\nexec sleep 30\n'

    def test_a_killed_engine_is_announced_once_after_its_events(self) -> None:
        emitted = self.run_engine(self.CHECKING, stop=False)
        self.assertEqual([args[0] for args in emitted], ["backend_event", "engine_exited"])
        self.assertEqual(emitted[1], ("engine_exited",))

    def test_stopping_the_engine_announces_nothing(self) -> None:
        emitted = self.run_engine(self.CHECKING, stop=True)
        self.assertEqual([args[0] for args in emitted], ["backend_event"])


class DownloadRequestTests(unittest.IsolatedAsyncioTestCase):
    async def request(self, method: str, *, error: bool = False, end: str = "reply") -> Any:
        backend = main.BackendProcess("unused")

        async def started() -> None:
            return None

        class Writer:
            def write(self, payload: bytes) -> None:
                self.message = main.json.loads(payload)

            async def drain(self) -> None:
                loop = asyncio.get_running_loop()
                if end == "exit":
                    loop.call_soon(backend._fail_all_pending, "engine_exited", "Engine process exited")
                    return
                if end == "cancel":
                    loop.call_soon(asyncio.current_task().cancel)
                    return
                # Deliver after request starts awaiting. A zero deadline
                # expires deterministically, without real-time sleeps.
                reply = {"id": self.message["id"]}
                reply.update({"error": {"code": "download_failed", "message": "offline"}}
                             if error else {"result": {"staged": True}})
                loop.call_soon(backend._resolve, reply)

        backend.ensure_started = started
        backend.proc = types.SimpleNamespace(stdin=Writer())
        try:
            with mock.patch.object(main, "REQUEST_TIMEOUT", 0):
                return await backend.request(method)
        finally:
            self.assertEqual(backend._pending, {})

    async def test_update_downloads_outlive_the_normal_request_deadline(self) -> None:
        for method in ("system.updateStage", "system.installPrBuild"):
            with self.subTest(method=method):
                self.assertEqual(await self.request(method), {"staged": True})

    async def test_agent_starts_and_stops_on_a_card_outlive_the_normal_request_deadline(self) -> None:
        # ADR 0025: in a card's prefix the Agent helper takes minutes to start,
        # and a cancel during a resume stops that start before it answers (#434).
        # A pause's stop waits minutes for the Agent's last writes (#452).
        for method in ("install.pause", "install.resume", "install.cancel"):
            with self.subTest(method=method):
                self.assertEqual(await self.request(method), {"staged": True})

    async def test_download_failure_still_reaches_the_caller(self) -> None:
        with self.assertRaises(main.BackendError) as raised:
            await self.request("system.updateStage", error=True)
        self.assertEqual(raised.exception.code, "download_failed")

    async def test_other_requests_keep_their_deadline(self) -> None:
        # install.run answers before its Agent step, so it needs no Agent start's deadline.
        for method in ("system.getStatus", "install.run"):
            with self.subTest(method=method):
                with self.assertRaises(main.BackendError) as raised:
                    await self.request(method)
                self.assertEqual(raised.exception.code, "timeout")

    async def test_engine_exit_ends_a_download_wait(self) -> None:
        with self.assertRaises(main.BackendError) as raised:
            await self.request("system.updateStage", end="exit")
        self.assertEqual(raised.exception.code, "engine_exited")

    async def test_cancelled_caller_leaves_no_pending_request(self) -> None:
        with self.assertRaises(asyncio.CancelledError):
            await self.request("system.installPrBuild", end="cancel")


class RpcForwarderTests(unittest.TestCase):
    def test_forwards_method_and_params_unchanged(self) -> None:
        backend = StubBackend(result={"addon": {"id": "x"}})
        params = {"providerId": "Curse", "externalId": "1", "channel": "beta"}
        out = asyncio.run(plugin_with(backend).rpc("addons.install", params))
        self.assertEqual(out, {"addon": {"id": "x"}})
        self.assertEqual(backend.calls, [("addons.install", params)])

    def test_no_params(self) -> None:
        backend = StubBackend(result={"addons": []})
        asyncio.run(plugin_with(backend).rpc("addons.list"))
        self.assertEqual(backend.calls, [("addons.list", None)])

    def test_engine_error_becomes_an_envelope(self) -> None:
        backend = StubBackend(error=main.BackendError("method_not_found", "Unknown method: nope"))
        out = asyncio.run(plugin_with(backend).rpc("nope", {}))
        self.assertEqual(out, {"__error": {"code": "method_not_found", "message": "Unknown method: nope"}})

    def test_non_string_method_is_refused_without_a_call(self) -> None:
        backend = StubBackend(result={})
        out = asyncio.run(plugin_with(backend).rpc(42, {}))  # type: ignore[arg-type]
        self.assertEqual(out["__error"]["code"], "invalid_request")
        self.assertEqual(backend.calls, [])


_CONTRACTS = Path(__file__).resolve().parent.parent / "backend" / "src" / "api" / "contracts.ts"


def contract_keys(interface: str) -> set[str]:
    """The top-level keys of an `export interface` in contracts.ts."""
    source = _CONTRACTS.read_text(encoding="utf-8")
    body = source.split(f"export interface {interface} {{\n", 1)[1].split("\n}\n", 1)[0]
    return set(re.findall(r"^  (\w+):", body, re.M))


class BridgeContractTests(unittest.TestCase):
    """The contract declares main.py's own methods and events; main.py
    must answer and emit exactly those."""

    def test_every_declared_bridge_method_has_a_handler(self) -> None:
        declared = contract_keys("BridgeMethodMap")
        self.assertIn("get_status", declared)
        for name in declared:
            with self.subTest(name):
                self.assertTrue(inspect.iscoroutinefunction(getattr(main.Plugin, name, None)))

    def test_every_public_handler_is_declared(self) -> None:
        handlers = {
            name
            for name, fn in inspect.getmembers(main.Plugin, inspect.iscoroutinefunction)
            if not name.startswith("_")
        }
        # `rpc` is the engine's transport, typed by MethodMap.
        self.assertEqual(handlers - {"rpc"}, contract_keys("BridgeMethodMap"))

    def test_every_emitted_event_is_declared(self) -> None:
        source = (_CONTRACTS.parent.parent.parent.parent / "main.py").read_text(encoding="utf-8")
        emitted = set(re.findall(r"decky\.emit\(\s*\"(\w+)\"", source))
        self.assertEqual(emitted, contract_keys("BridgeEventMap"))


class EngineSelectionTests(unittest.TestCase):
    """At load the bridge picks the engine binary from the machine name
    (`uname -m`) and logs both."""

    def load_on(self, machine: str) -> tuple[Any, list[str]]:
        with machine_name(machine), self.assertLogs(_decky.logger, level="INFO") as logs:
            plugin = main.Plugin()
            asyncio.run(plugin._main())
        return plugin, logs.output

    def test_x86_64_selects_the_x86_64_engine(self) -> None:
        plugin, _ = self.load_on("x86_64")
        self.assertEqual(plugin.backend.binary_path, "/nonexistent/bin/wowdeck-x86_64")

    def test_aarch64_selects_the_aarch64_engine(self) -> None:
        plugin, _ = self.load_on("aarch64")
        self.assertEqual(plugin.backend.binary_path, "/nonexistent/bin/wowdeck-aarch64")

    def test_arm64_selects_the_aarch64_engine(self) -> None:
        plugin, _ = self.load_on("arm64")
        self.assertEqual(plugin.backend.binary_path, "/nonexistent/bin/wowdeck-aarch64")

    def test_an_unknown_machine_selects_no_engine(self) -> None:
        plugin, _ = self.load_on("riscv64")
        self.assertIsNone(plugin.backend)

    def test_the_log_names_the_machine_and_the_engine(self) -> None:
        _, logs = self.load_on("aarch64")
        self.assertIn(f"INFO:{_decky.logger.name}:Machine aarch64: engine binary wowdeck-aarch64", logs)


class UnsupportedMachineTests(unittest.TestCase):
    """A machine with no engine binary: every call answers
    unsupported_architecture, and no process is ever spawned."""

    def plugin_on(self, machine: str) -> Any:
        with machine_name(machine):
            plugin = main.Plugin()
            asyncio.run(plugin._main())
        return plugin

    def test_get_status_names_the_machine(self) -> None:
        plugin = self.plugin_on("riscv64")
        out = asyncio.run(plugin.get_status())
        self.assertEqual(
            out,
            {
                "ok": False,
                "code": "unsupported_architecture",
                "message": "WoWDeck doesn't run on riscv64 devices.",
            },
        )

    def test_a_forwarded_rpc_returns_the_same_envelope(self) -> None:
        plugin = self.plugin_on("riscv64")
        out = asyncio.run(plugin.rpc("addons.list"))
        self.assertEqual(
            out,
            {
                "__error": {
                    "code": "unsupported_architecture",
                    "message": "WoWDeck doesn't run on riscv64 devices.",
                }
            },
        )

    def test_calls_spawn_nothing(self) -> None:
        plugin = self.plugin_on("riscv64")
        asyncio.run(plugin.get_status())
        asyncio.run(plugin.rpc("addons.list"))
        self.assertIsNone(plugin.backend)


class SystemEnvironTest(unittest.TestCase):
    """The engine gets the system's library path, not PyInstaller's."""

    def run_frozen(self, environ: dict[str, str], frozen: bool = True) -> dict[str, str]:
        saved_env, saved_frozen = dict(main.os.environ), getattr(sys, "frozen", None)
        main.os.environ.clear()
        main.os.environ.update(environ)
        sys.frozen = frozen  # type: ignore[attr-defined]
        try:
            return main._system_environ()
        finally:
            main.os.environ.clear()
            main.os.environ.update(saved_env)
            if saved_frozen is None:
                del sys.frozen  # type: ignore[attr-defined]
            else:
                sys.frozen = saved_frozen  # type: ignore[attr-defined]

    def test_bundle_path_dropped_when_there_was_none(self) -> None:
        env = self.run_frozen({"LD_LIBRARY_PATH": "/tmp/_MEI123", "PATH": "/usr/bin"})
        self.assertNotIn("LD_LIBRARY_PATH", env)
        self.assertEqual(env["PATH"], "/usr/bin")

    def test_earlier_path_restored(self) -> None:
        env = self.run_frozen({"LD_LIBRARY_PATH": "/tmp/_MEI123", "LD_LIBRARY_PATH_ORIG": "/opt/lib"})
        self.assertEqual(env["LD_LIBRARY_PATH"], "/opt/lib")
        self.assertNotIn("LD_LIBRARY_PATH_ORIG", env)

    def test_left_alone_when_not_frozen(self) -> None:
        env = self.run_frozen({"LD_LIBRARY_PATH": "/opt/lib"}, frozen=False)
        self.assertEqual(env["LD_LIBRARY_PATH"], "/opt/lib")



class EnsureExecutableTest(unittest.TestCase):
    """Decky's installer drops file modes; the engine must still start."""

    def binary(self, mode: int) -> str:
        fd, path = tempfile.mkstemp()
        os.close(fd)
        os.chmod(path, mode)
        self.addCleanup(os.remove, path)
        return path

    def test_restores_the_execute_bit_the_installer_dropped(self) -> None:
        path = self.binary(0o600)  # as Decky left it on DroidDeck (DEVICE 2026-10-31)
        main._ensure_executable(path)
        self.assertTrue(os.access(path, os.X_OK))
        self.assertEqual(stat.S_IMODE(os.stat(path).st_mode), 0o711)

    def test_leaves_an_executable_binary_alone(self) -> None:
        path = self.binary(0o755)
        main._ensure_executable(path)
        self.assertEqual(stat.S_IMODE(os.stat(path).st_mode), 0o755)

    def test_a_missing_binary_is_left_to_the_start_to_report(self) -> None:
        main._ensure_executable("/nonexistent/wowdeck")

# Answers every request line with a null result, as a live engine would.
FAKE_ENGINE = """#!/usr/bin/env python3
import json, sys
for line in sys.stdin:
    print(json.dumps({"id": json.loads(line)["id"], "result": None}), flush=True)
"""


class StoppedEngineTests(unittest.TestCase):
    """A stopped backend (plugin unload) never starts another engine."""

    def test_a_request_after_stop_starts_no_engine(self) -> None:
        async def scenario() -> None:
            with tempfile.TemporaryDirectory() as tmp:
                binary = os.path.join(tmp, "engine")
                Path(binary).write_text(FAKE_ENGINE)
                os.chmod(binary, 0o755)
                main.decky.DECKY_PLUGIN_RUNTIME_DIR = tmp  # type: ignore[attr-defined]
                main.decky.DECKY_USER_HOME = tmp  # type: ignore[attr-defined]
                backend = main.BackendProcess(binary)
                backend._last_start = -main.RESTART_MIN_DELAY  # no restart pacing in the test
                self.assertIsNone(await backend.request("system.getStatus"))
                backend.stop()
                # A frontend call that arrives while Decky unloads the plugin:
                # an engine started now would outlive the plugin.
                backend._last_start = -main.RESTART_MIN_DELAY
                try:
                    with self.assertRaises(main.BackendError) as raised:
                        await backend.request("system.getStatus")
                    self.assertEqual(raised.exception.code, "engine_stopped")
                    self.assertFalse(backend.running)
                finally:
                    backend.stop()

        asyncio.run(scenario())


# A stand-in engine: says "ready" once its signal setup is done, then idles.
_ENGINE = "import time; print('ready', flush=True); time.sleep(60)"
_ENGINE_IGNORING_SIGTERM = (
    "import signal, time; signal.signal(signal.SIGTERM, signal.SIG_IGN); "
    "print('ready', flush=True); time.sleep(60)"
)


def _kill_quietly(pid: int) -> None:
    with contextlib.suppress(ProcessLookupError):
        os.kill(pid, 9)


def _has_exited(pid: int) -> bool:
    """True once `pid` has exited, reaped or not (WNOWAIT leaves it to asyncio)."""
    try:
        info = os.waitid(os.P_PID, pid, os.WEXITED | os.WNOHANG | os.WNOWAIT)
    except ChildProcessError:
        return True
    return info is not None


class ShutdownTests(unittest.TestCase):
    """Decky up to v4.0.0 starves the plugin's event loop once it asks the plugin
    to stop (decky-loader#975): `_unload` gets no loop turn after its first
    real suspension, and Decky SIGKILLs the plugin 5 s later (#331). So the
    shutdown hooks must finish in one step, with the engine already gone.
    The test drives the coroutine one step without giving the loop a turn,
    as Decky's starved loop does."""

    def run_hook_in_one_step(self, hook: str, engine: str) -> int:
        async def scenario() -> tuple[bool, int, Any]:
            backend = main.BackendProcess("/nonexistent")
            backend.proc = await asyncio.create_subprocess_exec(
                sys.executable, "-c", engine,
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
            )
            pid = backend.proc.pid
            self.addCleanup(_kill_quietly, pid)
            assert backend.proc.stdout is not None
            self.assertEqual(await backend.proc.stdout.readline(), b"ready\n")
            plugin = main.Plugin()
            plugin.backend = backend
            step = getattr(plugin, hook)()
            try:
                step.send(None)
            except StopIteration:
                finished = True
            else:
                finished = False
                step.close()
            return finished, pid, backend.proc

        finished, pid, proc_after = asyncio.run(scenario())
        self.assertTrue(finished, f"{hook} suspended; under Decky it would never resume")
        self.assertIsNone(proc_after)
        self.assertTrue(_has_exited(pid), "the engine was still running after the hook")
        return pid

    def test_unload_stops_the_engine_without_suspending(self) -> None:
        self.run_hook_in_one_step("_unload", _ENGINE)

    def test_uninstall_stops_the_engine_without_suspending(self) -> None:
        self.run_hook_in_one_step("_uninstall", _ENGINE)

    def test_an_engine_ignoring_sigterm_is_killed(self) -> None:
        with mock.patch.object(main, "ENGINE_STOP_TIMEOUT", 0.3):
            self.run_hook_in_one_step("_unload", _ENGINE_IGNORING_SIGTERM)


_DECKY_SOCKET_MODULE = "decky_loader.localplatform.localsocket"


def decky_socket(at_eof: str | None) -> Any:
    """Decky's UnixSocket as far as the plugin's read loop uses it. A read at
    end of file answers "" up to v4.0.0 and None since decky-loader#972."""

    class UnixSocket:
        async def _read_single_line(self, reader: asyncio.StreamReader) -> str | None:
            try:
                return (await reader.readuntil()).decode()
            except asyncio.IncompleteReadError as err:
                return err.partial.decode() or at_eof

    return UnixSocket


class ClosedSocketTests(unittest.IsolatedAsyncioTestCase):
    """Decky up to v4.0.0 closes the plugin's socket right after its stop
    signal. A plugin that sees the closed socket first never sees the signal:
    Decky's read loop spins at end of file (#570). WoWDeck then stops itself."""

    def setUp(self) -> None:
        self.kill = mock.patch.object(main.os, "kill").start()
        mock.patch.object(main, "STOP_SIGNAL_GRACE", 0).start()
        self.addCleanup(mock.patch.stopall)

    async def load_under(self, socket_class: Any) -> Any:
        """A plugin loaded by a Decky whose socket module holds `socket_class`."""
        module = types.ModuleType(_DECKY_SOCKET_MODULE)
        module.UnixSocket = socket_class  # type: ignore[attr-defined]
        mock.patch.dict(sys.modules, {_DECKY_SOCKET_MODULE: module}).start()
        plugin = main.Plugin()
        await plugin._main()
        return plugin

    async def read(self, socket: Any, *sent: bytes) -> asyncio.Task[Any]:
        """Decky's next read of a socket that closed after `sent`, a few loop turns in."""
        reader = asyncio.StreamReader()
        for data in sent:
            reader.feed_data(data)
        reader.feed_eof()
        read = asyncio.create_task(socket._read_single_line(reader))
        for _ in range(20):
            await asyncio.sleep(0)
        self.addCleanup(read.cancel)
        return read

    async def test_a_closed_socket_without_a_stop_signal_stops_the_plugin(self) -> None:
        socket_class = decky_socket(at_eof="")
        await self.load_under(socket_class)
        read = await self.read(socket_class())
        self.assertFalse(read.done(), "Decky's read loop would spin")
        self.kill.assert_called_once_with(os.getpid(), signal.SIGTERM)

    async def test_a_stop_signal_that_came_first_is_not_sent_again(self) -> None:
        socket_class = decky_socket(at_eof="")
        plugin = await self.load_under(socket_class)
        await plugin._unload()
        read = await self.read(socket_class())
        self.assertFalse(read.done(), "Decky's read loop would spin")
        self.kill.assert_not_called()

    async def test_messages_pass_through_unchanged(self) -> None:
        socket_class = decky_socket(at_eof="")
        await self.load_under(socket_class)
        for sent in (b'{"id": 1}\n', b'{"id": 1}'):
            with self.subTest(sent=sent):
                read = await self.read(socket_class(), sent)
                self.assertEqual(read.result(), sent.decode())
        self.kill.assert_not_called()

    async def test_a_decky_that_handles_the_closed_socket_is_left_to_it(self) -> None:
        socket_class = decky_socket(at_eof=None)
        await self.load_under(socket_class)
        read = await self.read(socket_class())
        self.assertIsNone(read.result())
        self.kill.assert_not_called()

    async def test_a_decky_with_another_reader_is_left_alone(self) -> None:
        class NoReader:
            pass

        class PlainReader:
            def _read_single_line(self, reader: Any) -> str:
                return ""

        class OtherArguments:
            async def _read_single_line(self, reader: Any, limit: int) -> str:
                return ""

        for socket_class in (None, NoReader, PlainReader, OtherArguments):
            with self.subTest(socket_class=socket_class):
                before = dict(vars(socket_class)) if socket_class else None
                await self.load_under(socket_class)
                self.assertEqual(dict(vars(socket_class)) if socket_class else None, before)



_RECOVERY_FIXTURES = Path(__file__).resolve().parent.parent / "tests" / "fixtures" / "recovery-packages"
_ZIP_URL = "https://github.com/sigboe/wowdeck/releases/download/v0.2.0/WoWDeck.zip"


def _release(tag: str, *, draft: bool = False, zip_url: str | None = None, digest: str | None = None) -> dict[str, Any]:
    assets = [{"name": "WoWDeck.zip", "browser_download_url": zip_url, "digest": digest}] if zip_url else []
    return {"tag_name": tag, "draft": draft, "assets": [{"name": "notes.txt"}, *assets]}


class _Download(io.BytesIO):
    headers: dict[str, str] = {}


class RecoveryTests(unittest.IsolatedAsyncioTestCase):
    """recover_releases and recover_stage, through a fake HTTP layer and the
    shared recovery package fixtures: no network, no engine."""

    def setUp(self) -> None:
        self.good = (_RECOVERY_FIXTURES / "good.zip").read_bytes()
        self.digest = "sha256:" + hashlib.sha256(self.good).hexdigest()
        self.asked: list[str] = []
        self.answers: dict[str, Any] = {}
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.temp = Path(temp.name)

    def fake_github(self, url: str) -> Any:
        self.asked.append(url)
        answer = self.answers.get(url.split("?")[0])
        if answer is None or isinstance(answer, Exception):
            raise answer or OSError("offline")
        return answer

    def answer(self, latest: Any, listed: Any) -> None:
        self.answers = {
            "https://api.github.com/repos/sigboe/wowdeck/releases/latest": latest,
            "https://api.github.com/repos/sigboe/wowdeck/releases": listed,
        }

    async def listed_plugin(self) -> Any:
        plugin = main.Plugin()
        plugin.recovery_temp_dir = str(self.temp)
        self.answer(
            _release("v0.2.0", zip_url=_ZIP_URL, digest=self.digest),
            [_release("v0.2.0", zip_url=_ZIP_URL, digest=self.digest)],
        )
        with mock.patch.object(main, "_github_json", self.fake_github):
            await plugin.recover_releases()
        return plugin

    async def test_releases_report_both_lists_as_published(self) -> None:
        self.answer(
            _release("v1.5.2", zip_url="https://example.test/a.zip", digest="sha256:" + "a" * 64),
            [
                _release("v1.6.0-beta.9", zip_url="https://example.test/b.zip"),
                _release("v1.6.0-beta.10", draft=True),
                "not a release",
            ],
        )
        plugin = main.Plugin()
        with mock.patch.object(main, "_github_json", self.fake_github), mock.patch.object(
            main.decky, "DECKY_PLUGIN_VERSION", "1.5.2", create=True
        ):
            out = await plugin.recover_releases()
        self.assertEqual(out["current"], "1.5.2")
        self.assertEqual(
            out["latest"],
            [{"tag": "v1.5.2", "draft": False, "zip": {"url": "https://example.test/a.zip", "digest": "sha256:" + "a" * 64}}],
        )
        self.assertEqual(
            out["releases"],
            [
                {"tag": "v1.6.0-beta.9", "draft": False, "zip": {"url": "https://example.test/b.zip", "digest": None}},
                {"tag": "v1.6.0-beta.10", "draft": True, "zip": None},
            ],
        )
        self.assertIn("https://api.github.com/repos/sigboe/wowdeck/releases?per_page=100", self.asked)

    async def test_a_failed_check_is_a_state_not_an_exception(self) -> None:
        self.answer(OSError("offline"), _release("v1.5.2"))
        with mock.patch.object(main, "_github_json", self.fake_github):
            out = await main.Plugin().recover_releases()
        self.assertIsNone(out["latest"])
        # A list answer that is no list reads as no releases.
        self.assertEqual(out["releases"], [])

    @staticmethod
    def http_error(code: int, headers: dict[str, str]) -> urllib.error.HTTPError:
        message = email.message.Message()
        for name, value in headers.items():
            message[name] = value
        return urllib.error.HTTPError("https://api.github.com/x", code, "refused", message, None)

    async def test_a_rate_limited_check_says_when_github_allows_the_next(self) -> None:
        limited = self.http_error(403, {"x-ratelimit-remaining": "0", "x-ratelimit-reset": "1797430744"})
        self.answer(limited, limited)
        with mock.patch.object(main, "_github_json", self.fake_github):
            out = await main.Plugin().recover_releases()
        self.assertEqual((out["latest"], out["releases"], out["retryAt"]), (None, None, 1797430744000))

    async def test_a_burst_limit_counts_its_retry_after_from_now(self) -> None:
        self.answer(self.http_error(429, {"retry-after": "60"}), [])
        with mock.patch.object(main, "_github_json", self.fake_github), mock.patch.object(
            main.time, "time", return_value=1_000.0
        ):
            out = await main.Plugin().recover_releases()
        self.assertEqual(out["retryAt"], 1_060_000)
        self.assertEqual(out["releases"], [])

    async def test_other_failures_carry_no_retry_time(self) -> None:
        self.answer(self.http_error(404, {}), self.http_error(403, {"x-ratelimit-remaining": "12"}))
        with mock.patch.object(main, "_github_json", self.fake_github):
            out = await main.Plugin().recover_releases()
        self.assertIsNone(out["retryAt"])

    async def test_the_engines_releases_url_override_is_honoured(self) -> None:
        with mock.patch.dict(os.environ, {"WOWDECK_RELEASES_URL": "https://example.test/repos/x/releases/latest"}):
            with mock.patch.object(main, "_github_json", self.fake_github):
                await main.Plugin().recover_releases()
        self.assertCountEqual(
            self.asked,
            ["https://example.test/repos/x/releases/latest", "https://example.test/repos/x/releases?per_page=100"],
        )

    async def test_a_listed_build_is_staged_privately_for_deckys_installer(self) -> None:
        plugin = await self.listed_plugin()
        stale = self.temp / ".wowdeck-recovery-old.zip"
        stale.write_bytes(b"old")
        with mock.patch("urllib.request.OpenerDirector.open", return_value=_Download(self.good)):
            out = await plugin.recover_stage(_ZIP_URL, "0.2.0", self.digest)
        self.assertTrue(out["ok"], out)
        path = Path(out["artifact"].removeprefix("file://"))
        self.assertTrue(out["artifact"].startswith("file:///"))
        self.assertEqual(path.parent, self.temp)
        self.assertEqual(path.read_bytes(), self.good)
        self.assertEqual(path.stat().st_mode & 0o777, 0o600)
        self.assertEqual(out["version"], "0.2.0")
        self.assertEqual(out["sha256"], hashlib.sha256(self.good).hexdigest())
        self.assertFalse(stale.exists())
        self.assertEqual(list(self.temp.iterdir()), [path])

    async def test_only_a_listed_build_with_its_digest_and_version_is_staged(self) -> None:
        plugin = await self.listed_plugin()
        opened = mock.Mock(side_effect=AssertionError("nothing may be downloaded"))
        with mock.patch("urllib.request.OpenerDirector.open", opened):
            for args in [
                ("https://example.test/other.zip", "0.2.0", self.digest),
                (_ZIP_URL, "0.2.0", "sha256:" + "0" * 64),
                (_ZIP_URL, "0.3.0", self.digest),
            ]:
                with self.subTest(args=args):
                    out = await plugin.recover_stage(*args)
                    self.assertEqual(out, {"ok": False, "message": main.RECOVERY_STAGE_FAILED})
        self.assertEqual(list(self.temp.iterdir()), [])

    async def test_nothing_is_staged_before_a_check(self) -> None:
        out = await main.Plugin().recover_stage(_ZIP_URL, "0.2.0", self.digest)
        self.assertFalse(out["ok"])

    async def test_a_rejected_package_stages_nothing(self) -> None:
        for name in ["wrong-version.zip", "corrupt.zip"]:
            with self.subTest(package=name):
                data = (_RECOVERY_FIXTURES / name).read_bytes()
                plugin = main.Plugin()
                plugin.recovery_temp_dir = str(self.temp)
                digest = "sha256:" + hashlib.sha256(data).hexdigest()
                self.answer(_release("v0.2.0", zip_url=_ZIP_URL, digest=digest), [])
                with mock.patch.object(main, "_github_json", self.fake_github):
                    await plugin.recover_releases()
                with mock.patch("urllib.request.OpenerDirector.open", return_value=_Download(data)):
                    out = await plugin.recover_stage(_ZIP_URL, "0.2.0", digest)
                self.assertEqual(out, {"ok": False, "message": main.RECOVERY_STAGE_FAILED})
                self.assertEqual(list(self.temp.iterdir()), [])
                self.assertFalse(plugin.recovery_staging)

    async def test_a_damaged_download_stages_nothing(self) -> None:
        plugin = await self.listed_plugin()
        with mock.patch("urllib.request.OpenerDirector.open", return_value=_Download(self.good[:40])):
            out = await plugin.recover_stage(_ZIP_URL, "0.2.0", self.digest)
        self.assertFalse(out["ok"])
        self.assertEqual(list(self.temp.iterdir()), [])

    def test_the_release_check_refuses_plain_http(self) -> None:
        with self.assertRaises(ValueError):
            main._github_json("http://api.github.com/repos/sigboe/wowdeck/releases/latest")


# A plugin process as Decky runs it: a loop that runs until the shutdown hook
# raises SystemExit, then a closed loop and a normal end of the process. It
# stops while both of the Recovery screen's requests wait for an answer.
_STOPPED_DURING_THE_RECOVERY_CHECK = """
import asyncio, sys, threading
sys.path.insert(0, sys.argv[1])
from test_main_bridge import main

asking = threading.Semaphore(0)

def never_answers(url):
    asking.release()
    threading.Event().wait()

async def stop_during_the_check():
    plugin = main.Plugin()
    check = asyncio.ensure_future(plugin.recover_releases())
    for _ in range(2):
        while not asking.acquire(blocking=False):
            await asyncio.sleep(0.001)
    await plugin._unload()
    print("stopping", check.done(), flush=True)
    sys.exit(0)

main._github_json = never_answers
loop = asyncio.new_event_loop()
asyncio.set_event_loop(loop)
loop.create_task(stop_during_the_check())
try:
    loop.run_forever()
except SystemExit:
    pass
finally:
    loop.close()
"""


class RecoveryCheckShutdownTests(unittest.TestCase):
    def test_the_process_ends_during_a_request_that_never_answers(self) -> None:
        with subprocess.Popen(
            [sys.executable, "-c", _STOPPED_DURING_THE_RECOVERY_CHECK, str(Path(__file__).resolve().parent)],
            stdout=subprocess.PIPE,
            text=True,
        ) as process:
            try:
                assert process.stdout is not None
                self.assertEqual(process.stdout.readline(), "stopping False\n")
                self.assertEqual(process.wait(timeout=1), 0)
            except subprocess.TimeoutExpired:
                self.fail("the process waits for GitHub's answer; Decky would kill it after 5 s")
            finally:
                process.kill()


if __name__ == "__main__":
    unittest.main()
