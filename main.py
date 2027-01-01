"""WoWDeck Addon Manager for Decky.

Thin Decky plugin backend. All addon management logic lives in the standalone
engine binary for this machine (`bin/wowdeck-<uname -m>`), which is spawned
and supervised from here.
Communication is newline-delimited JSON (JSONL) over the child process
stdin/stdout.

Protocol (see backend/src/api/contracts.ts):

  request  -> {"id": 1, "method": "addons.list", "params": {...}}\\n
  response <- {"id": 1, "result": {...}}\\n
             {"id": 1, "error": {"code": "...", "message": "..."}}\\n
  event    <- {"event": "addons.changed", "params": {...}}\\n

Events are relayed to the frontend via decky.emit("backend_event", payload).
An engine that ends by itself is announced with decky.emit("engine_exited").
"""

from __future__ import annotations

import asyncio
import contextlib
import glob
import importlib.util
import inspect
import json
import os
import platform
import re
import signal
import stat
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable
from types import ModuleType
from typing import Any

import decky

# Machine name (`uname -m`) to the engine binary in bin/ built for it
# (tools/package.py ENGINES).
ENGINE_BINARIES = {
    "x86_64": "wowdeck-x86_64",
    # `uname -m` says aarch64 on arm64 Linux; arm64 is platform.machine()'s
    # name elsewhere. Both start the same engine.
    "aarch64": "wowdeck-aarch64",
    "arm64": "wowdeck-aarch64",
}
UNSUPPORTED_ARCHITECTURE = "unsupported_architecture"
START_TIMEOUT = 10.0
REQUEST_TIMEOUT = 120.0
# Requests that start Blizzard's Agent helper and answer once it runs, or
# wait on its stop. In a card's prefix (ADR 0025) every Wine process takes
# 60-70 s to start and the Agent answered about 105 s after its start (spike #367), so the engine
# waits up to 400 s for it (AgentHelper.ts, CARD_START_MS), and
# install.resume then makes one Agent call of up to 100 s (AGENT_CALL_MS).
# The engine bounds both itself; this deadline leaves 100 s over for the
# reads between its waits on a slow card, and room for the Agent forgetting
# the clients a cancel or a handoff left (#436, up to 50 s; LeftClients.ts
# FORGET_WAIT_MS) with 40 s over (backend/tests/install-wow-card.test.ts
# checks the sums). install.cancel shares it (#434): a cancel during a
# resume cuts the start short, but still waits for a resume's Agent call
# under way and for the card's prefix to go quiet before it removes the
# partial client, so it never times out at the bridge while the engine
# carries on. A stop in a card's prefix waits up to 4 minutes for the Agent's
# last writes to reach the card (#452, AgentHelper.ts CARD_STOP_MS):
# install.pause waits on it, and a resume can wait on a pause's stop before
# its start, so the deadline covers that too. install.run answers before
# its Agent step, so it keeps the normal deadline.
AGENT_START_TIMEOUT = 900.0
AGENT_START_REQUESTS = frozenset({"install.pause", "install.resume", "install.cancel"})
RESTART_MIN_DELAY = 1.0
RESTART_MAX_DELAY = 30.0
# Grace for the engine to exit after SIGTERM, then after SIGKILL. Together
# they stay under the 5 s Decky waits before it SIGKILLs the plugin itself.
ENGINE_STOP_TIMEOUT = 3.0
ENGINE_KILL_TIMEOUT = 1.0
# How long a closed socket waits for Decky's stop signal (_stop_at_closed_socket).
# Decky sends the signal first, so it is normally there within a millisecond.
STOP_SIGNAL_GRACE = 1.0
# Largest single JSON line accepted from the engine (asyncio default: 64 KiB).
ENGINE_LINE_LIMIT = 16 * 1024 * 1024

# The one generated runtime resource tools/package.py writes next to the
# engine binary when an authorized key was available at build time (a CI
# secret, or a local file literally named CURSEFORGE_API_KEY at the repo
# root — gitignored, holding only the key this project is authorized to
# ship). Absent in a fork/dev build that had neither — a fully supported,
# no-crash configuration (the engine falls back to a user-provided key,
# same as always). Never logged, never echoed — only whether it was found.
CURSEFORGE_KEY_RESOURCE_NAME = "bundled-curseforge-key"


def _read_bundled_curseforge_key() -> str | None:
    """Reads the packaged resource without ever logging its contents."""
    path = os.path.join(decky.DECKY_PLUGIN_DIR, "bin", CURSEFORGE_KEY_RESOURCE_NAME)
    try:
        with open(path, "r", encoding="utf-8") as f:
            value = f.read().strip()
    except OSError:
        return None
    return value or None


def _system_environ() -> dict[str, str]:
    """os.environ as the system set it, for the engine and what it runs.

    Decky Loader is a PyInstaller bundle: it points LD_LIBRARY_PATH at its
    own unpacked libraries (/tmp/_MEI...) and keeps any earlier value in
    LD_LIBRARY_PATH_ORIG. Inherited, that makes the system programs the
    engine starts load the bundle's libraries; SteamOS's 7z (a /bin/sh
    wrapper) then fails on a libc mismatch (DEVICE 2026-10-22). The restore
    is PyInstaller's documented one, and only when running frozen.
    """
    env = dict(os.environ)
    if getattr(sys, "frozen", False):
        original = env.pop("LD_LIBRARY_PATH_ORIG", None)
        if original is None:
            env.pop("LD_LIBRARY_PATH", None)
        else:
            env["LD_LIBRARY_PATH"] = original
    return env



def _ensure_executable(path: str) -> None:
    """Give the engine binary back the execute bit Decky's installer dropped.

    Decky unpacks a plugin zip with Python's zipfile, which ignores the
    stored modes; running as root on SteamOS it chmods the plugin afterwards,
    but an unprivileged Decky (DroidDeck) leaves the binary at 0600 and the
    engine never starts (DEVICE 2026-10-31). A missing binary is left for the
    start itself to report.
    """
    try:
        if os.access(path, os.X_OK):
            return
        mode = os.stat(path).st_mode
        os.chmod(path, mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
        decky.logger.info("Engine binary was not executable; restored its execute bit")
    except OSError as exc:
        decky.logger.warning("Could not make the engine binary executable: %s", exc)

def _wait_for_exit(pid: int, timeout: float) -> bool:
    """Blocks until child `pid` exits or `timeout` passes; True if it exited.

    WNOWAIT leaves the exit status for asyncio's child watcher to collect, so
    the Process object still learns its return code if the loop runs again.
    """
    deadline = time.monotonic() + timeout
    while True:
        try:
            if os.waitid(os.P_PID, pid, os.WEXITED | os.WNOHANG | os.WNOWAIT) is not None:
                return True
        except ChildProcessError:  # already collected by the child watcher
            return True
        if time.monotonic() >= deadline:
            return False
        time.sleep(0.01)


def _stop_at_closed_socket(plugin: Plugin) -> None:
    """Keeps Decky's read loop from spinning once Decky closed the socket.

    Decky sends the stop signal and closes the plugin's socket a fraction of a
    millisecond later. When this process sees the closed socket first, Decky's
    read loop spins on empty reads, the signal is never handled, and Decky
    SIGKILLs the plugin 5 s later (#570). Here such a read waits instead, and
    when no signal has come after STOP_SIGNAL_GRACE, sends it itself.

    Needed up to Decky v4.0.0; decky-loader#972 (first in v4.0.1-pre2) answers
    None at end of file, which passes through. The reader is Decky's private
    code, so one with another name or shape is left alone.
    """
    module = sys.modules.get("decky_loader.localplatform.localsocket")
    socket_class = getattr(module, "UnixSocket", None)
    read = getattr(socket_class, "_read_single_line", None)
    if (
        socket_class is None
        or not inspect.iscoroutinefunction(read)
        or list(inspect.signature(read).parameters) != ["self", "reader"]
    ):
        return

    async def read_or_wait(self: Any, reader: Any) -> Any:
        line = await read(self, reader)
        if line == "" and reader.at_eof():
            await asyncio.sleep(STOP_SIGNAL_GRACE)
            if not plugin.stopping:
                decky.logger.info("Decky closed its socket and no stop signal came; stopping")
                os.kill(os.getpid(), signal.SIGTERM)
            while True:
                await asyncio.sleep(3600)
        return line

    socket_class._read_single_line = read_or_wait


class BackendError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(f"[{code}] {message}")
        self.code = code
        self.message = message


class BackendProcess:
    """Supervises the engine binary and implements the JSONL client."""

    def __init__(self, binary_path: str):
        self.binary_path = binary_path
        self.proc: asyncio.subprocess.Process | None = None
        self._next_id = 1
        self._pending: dict[int, asyncio.Future[Any]] = {}
        self._reader_task: asyncio.Task[None] | None = None
        self._stderr_task: asyncio.Task[None] | None = None
        self._lock = asyncio.Lock()
        self._last_start = 0.0
        self._stopping = False
        self.status: dict[str, Any] | None = None

    @property
    def running(self) -> bool:
        return self.proc is not None and self.proc.returncode is None

    async def ensure_started(self) -> None:
        async with self._lock:
            if self.running:
                return
            if self._stopping:
                # Stopped for unload or uninstall: a call that arrives while
                # Decky tears the plugin down must not start an engine the
                # plugin no longer supervises. `_main` builds a new backend.
                raise BackendError("engine_stopped", "Engine stopped")
            now = time.monotonic()
            since_last = now - self._last_start
            if since_last < RESTART_MIN_DELAY:
                await asyncio.sleep(RESTART_MIN_DELAY - since_last)
            self._last_start = time.monotonic()
            decky.logger.info("Starting engine binary: %s", self.binary_path)
            _ensure_executable(self.binary_path)
            runtime_dir = getattr(decky, "DECKY_PLUGIN_RUNTIME_DIR", None)
            data_dir = runtime_dir or os.path.join(decky.DECKY_PLUGIN_DIR, "data")
            os.makedirs(data_dir, exist_ok=True)
            env = {
                **_system_environ(),
                "WOWDECK_CHILD": "1",
                "WOWDECK_DATA_DIR": data_dir,
                # The installed plugin folder: about.get reads the bundled
                # THIRD_PARTY_NOTICES.md from it.
                "WOWDECK_PLUGIN_DIR": decky.DECKY_PLUGIN_DIR,
                "HOME": decky.DECKY_USER_HOME,
            }
            # Forwarded as a plain env var rather than leaving the engine to
            # read the file itself, so the engine binary has no filesystem-
            # path assumptions about its own install location baked in — it
            # already takes every other piece of runtime config this same
            # way (WOWDECK_DATA_DIR above, WOWDECK_CHILD, ...).
            bundled_key = _read_bundled_curseforge_key()
            if bundled_key:
                env["WOWDECK_BUNDLED_CURSEFORGE_API_KEY"] = bundled_key
            self.proc = await asyncio.create_subprocess_exec(
                self.binary_path,
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
                env=env,
                # One JSON message per line; addon descriptions and changelogs
                # are long HTML. asyncio's default 64 KiB line limit made
                # readline() raise on one, which ended the reader while the
                # engine kept running, so every later request timed out.
                limit=ENGINE_LINE_LIMIT,
            )
            self._reader_task = asyncio.create_task(self._read_stdout())
            self._stderr_task = asyncio.create_task(self._read_stderr())

    async def _read_stdout(self) -> None:
        proc = self.proc
        assert proc is not None and proc.stdout is not None
        try:
            while True:
                line = await proc.stdout.readline()
                if not line:
                    break
                line = line.strip()
                if not line:
                    continue
                try:
                    msg = json.loads(line)
                except json.JSONDecodeError:
                    decky.logger.warning("Engine sent invalid JSON: %.200s", line)
                    continue
                if "id" in msg and ("result" in msg or "error" in msg):
                    self._resolve(msg)
                elif "event" in msg:
                    await decky.emit("backend_event", msg)
                else:
                    decky.logger.warning("Engine sent unexpected message: %.200s", line)
        except (ValueError, asyncio.LimitOverrunError) as exc:
            decky.logger.error("Engine output could not be read: %s", exc)
        finally:
            self._fail_all_pending("engine_exited", "Engine process exited")
            if not self._stopping and self.proc is not None and self.proc.returncode is None:
                # Nobody reads its output any more: stop it so the next call
                # starts a fresh engine instead of timing out forever.
                decky.logger.warning("Engine stdout closed unexpectedly; stopping the engine")
                try:
                    self.proc.kill()
                except ProcessLookupError:
                    pass
            if not self._stopping:
                # What the engine had running (an update check any surface
                # started) can't report its end any more.
                await decky.emit("engine_exited")

    async def _read_stderr(self) -> None:
        proc = self.proc
        assert proc is not None and proc.stderr is not None
        while True:
            line = await proc.stderr.readline()
            if not line:
                break
            text = line.decode("utf-8", errors="replace").rstrip()
            if text:
                decky.logger.info("[engine] %s", text)

    def _resolve(self, msg: dict[str, Any]) -> None:
        fut = self._pending.pop(msg["id"], None)
        if fut is None or fut.done():
            return
        if "error" in msg:
            err = msg["error"] or {}
            fut.set_exception(
                BackendError(str(err.get("code", "unknown")), str(err.get("message", "unknown error")))
            )
        else:
            fut.set_result(msg.get("result"))

    def _fail_all_pending(self, code: str, message: str) -> None:
        for fut in self._pending.values():
            if not fut.done():
                fut.set_exception(BackendError(code, message))
        self._pending.clear()

    async def request(self, method: str, params: dict[str, Any] | None = None) -> Any:
        await self.ensure_started()
        proc = self.proc
        assert proc is not None and proc.stdin is not None
        msg_id = self._next_id
        self._next_id += 1
        fut: asyncio.Future[Any] = asyncio.get_running_loop().create_future()
        self._pending[msg_id] = fut
        payload = json.dumps({"id": msg_id, "method": method, "params": params or {}}, ensure_ascii=False)
        try:
            proc.stdin.write((payload + "\n").encode("utf-8"))
            await proc.stdin.drain()
            # Download bodies intentionally have no total time limit. Ending
            # this wait after 120 s reported failure while the engine kept
            # downloading and staged a package. Wait for success, failure or
            # system.cancelDownload; engine exit also fails pending futures.
            timeout = None if method in {"system.updateStage", "system.installPrBuild"} else REQUEST_TIMEOUT
            if method in AGENT_START_REQUESTS:
                timeout = AGENT_START_TIMEOUT
            return await asyncio.wait_for(fut, timeout)
        except (BrokenPipeError, ConnectionResetError):
            raise BackendError("engine_unavailable", "Engine process is not responding") from None
        except TimeoutError:
            raise BackendError("timeout", f"Request {method} timed out") from None
        finally:
            self._pending.pop(msg_id, None)

    def stop(self) -> None:
        """Stops the engine without ever yielding to the event loop.

        Synchronous on purpose. Once Decky asks the plugin to stop, its socket
        listener in this process spins at EOF and starves the event loop
        (decky-loader#975, in every stable Decky up to v4.0.0). An `await`
        that suspends inside `_unload` never resumes, and Decky SIGKILLs the
        plugin 5 s later (#331). `_stop_at_closed_socket` prevents that spin
        where it knows Decky's reader; this must hold where it doesn't.
        Blocking here is fine: the plugin is going away.
        """
        self._stopping = True
        proc = self.proc
        for task in (self._reader_task, self._stderr_task):
            if task is not None:
                task.cancel()
        self._reader_task = None
        self._stderr_task = None
        self._fail_all_pending("engine_stopped", "Engine stopped")
        if proc is not None and proc.returncode is None:
            with contextlib.suppress(ProcessLookupError):
                proc.terminate()
            if not _wait_for_exit(proc.pid, ENGINE_STOP_TIMEOUT):
                with contextlib.suppress(ProcessLookupError):
                    proc.kill()
                _wait_for_exit(proc.pid, ENGINE_KILL_TIMEOUT)
        self.proc = None


# The Recovery screen (GLOSSARY: Recovery screen, ADR-0013) works without
# the engine: main.py asks GitHub for the releases and stages the chosen
# build through recovery_updater.py; the frontend chooses the build with the
# shared version module (backend/src/api/version.ts). The same releases URL
# as the engine's update check (engine.ts, WOWDECK_RELEASES_URL overrides
# it), asked without a token: the repository is public.
RECOVERY_RELEASES_URL = "https://api.github.com/repos/sigboe/wowdeck/releases/latest"
RECOVERY_ZIP_ASSET = "WoWDeck.zip"
RECOVERY_SOCKET_TIMEOUT = 10
# One page of 100 releases is far below this.
RECOVERY_JSON_LIMIT = 4 * 1024 * 1024
RECOVERY_STAGE_FAILED = "The update could not be prepared"
# recovery_updater.py's staged and partial files in the temp directory.
RECOVERY_STAGED_GLOB = ".wowdeck-recovery-*"

_recovery_module: ModuleType | None = None


def _recovery_updater() -> ModuleType:
    """recovery_updater.py beside this file, loaded on first use.

    Decky puts only the plugin's py_modules/ on sys.path, so a plain import
    would not find it. Loading it lazily keeps a broken recovery module from
    stopping the plugin itself from loading.
    """
    global _recovery_module
    if _recovery_module is None:
        path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "recovery_updater.py")
        spec = importlib.util.spec_from_file_location("wowdeck_recovery_updater", path)
        if spec is None or spec.loader is None:
            raise ImportError("recovery_updater.py not found")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        _recovery_module = module
    return _recovery_module


def _github_json(url: str) -> Any:
    """One unauthenticated GitHub API answer, over verified HTTPS only.

    Blocking: run it in a worker thread. Raises on any failure.
    """
    if urllib.parse.urlparse(url).scheme != "https":
        raise ValueError("Recovery release check requires HTTPS")
    updater = _recovery_updater()
    opener = urllib.request.build_opener(
        updater.HTTPSRedirect(), urllib.request.HTTPSHandler(context=updater.tls_context())
    )
    request = urllib.request.Request(
        url,
        headers={
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "WoWDeck",
        },
    )
    with opener.open(request, timeout=RECOVERY_SOCKET_TIMEOUT) as response:
        body = response.read(RECOVERY_JSON_LIMIT + 1)
    if len(body) > RECOVERY_JSON_LIMIT:
        raise ValueError("Recovery release answer exceeds limits")
    return json.loads(body)


class _Unanswered:
    """A GitHub ask that failed; `retry_at` is when GitHub's rate limit lets
    the next one through (epoch ms), None for any other failure."""

    def __init__(self, retry_at: int | None = None):
        self.retry_at = retry_at


def _rate_limit_retry_at(exc: Exception) -> int | None:
    """When a rate-limited GitHub answer allows the next call, in epoch ms.

    The hourly limit answers 403 or 429 with `x-ratelimit-remaining: 0` and
    `x-ratelimit-reset` (epoch seconds); the burst limit sends `retry-after`
    (seconds). Anything else is not a rate limit: None.
    """
    if not isinstance(exc, urllib.error.HTTPError) or exc.code not in (403, 429) or exc.headers is None:
        return None
    try:
        retry_after = exc.headers.get("retry-after")
        if retry_after is not None:
            return int((time.time() + max(0, int(retry_after))) * 1000)
        if exc.headers.get("x-ratelimit-remaining") == "0":
            reset = exc.headers.get("x-ratelimit-reset")
            if reset is not None:
                return int(reset) * 1000
    except ValueError:
        return None
    return None


def _ask_github(url: str) -> Any:
    """`_github_json`, or `_Unanswered` on any failure: a failed check is a state."""
    try:
        return _github_json(url)
    except Exception as exc:  # offline, rate limited, bad TLS, bad JSON
        retry_at = _rate_limit_retry_at(exc)
        if isinstance(exc, urllib.error.HTTPError):
            exc.close()  # the refused answer's response
        # The type only: the message can carry the request URL.
        decky.logger.warning(
            "Recovery release check failed: %s%s",
            type(exc).__name__,
            " (GitHub rate limit)" if retry_at is not None else "",
        )
        return _Unanswered(retry_at)


async def _in_abandonable_thread(func: Callable[[str], Any], arg: str) -> Any:
    """`func(arg)` in a thread the end of the process doesn't wait for.

    Python joins `asyncio.to_thread`'s threads before the process ends, so a
    request still waiting for its answer held a stopping plugin open until
    Decky SIGKILLed it (#571). Only for work that may be cut off anywhere:
    whatever writes files stays on `asyncio.to_thread`.
    """
    loop = asyncio.get_running_loop()
    answer: asyncio.Future[Any] = loop.create_future()

    def settle(result: Any, error: BaseException | None) -> None:
        if answer.done():  # the caller was cancelled
            return
        if error is not None:
            answer.set_exception(error)
        else:
            answer.set_result(result)

    def work() -> None:
        result, error = None, None
        try:
            result = func(arg)
        except BaseException as exc:
            error = exc
        with contextlib.suppress(RuntimeError):  # the loop closed meanwhile
            loop.call_soon_threadsafe(settle, result, error)

    threading.Thread(target=work, daemon=True).start()
    return await answer


def _recovery_release(raw: Any) -> dict[str, Any] | None:
    """A GitHub release as the Recovery screen reads it (RecoveryRelease)."""
    if not isinstance(raw, dict) or not isinstance(raw.get("tag_name"), str):
        return None
    zip_asset = None
    for asset in raw.get("assets") or []:
        if isinstance(asset, dict) and asset.get("name") == RECOVERY_ZIP_ASSET:
            url = asset.get("browser_download_url")
            digest = asset.get("digest")
            if isinstance(url, str):
                zip_asset = {"url": url, "digest": digest if isinstance(digest, str) else None}
            break
    return {"tag": raw["tag_name"], "draft": raw.get("draft") is True, "zip": zip_asset}


def _sweep_recovery_files(temp_dir: str) -> None:
    """Removes earlier recovery staging files; a new stage replaces them."""
    for path in glob.glob(os.path.join(temp_dir, RECOVERY_STAGED_GLOB)):
        with contextlib.suppress(OSError):
            os.unlink(path)


# Plenty for an addon list export string (CurseForge ids + names for a
# very large addon list); guards read_text_file/save_text_file against
# an unrelated huge file.
MAX_TEXT_FILE_BYTES = 2 * 1024 * 1024


class Plugin:
    backend: BackendProcess | None = None
    # The machine name seen at load when it matched no engine binary; the
    # unsupported-architecture error names it.
    unsupported_machine: str | None = None
    # The Recovery screen's last answer: each WoWDeck.zip URL it listed, with
    # its tag and digest. recover_stage stages only one of these.
    recovery_assets: dict[str, tuple[str, str | None]] | None = None
    # Where recovery builds are staged; None is the OS temp directory.
    recovery_temp_dir: str | None = None
    recovery_staging: bool = False
    # Decky's stop signal has come: one of its shutdown hooks ran.
    stopping: bool = False

    async def _main(self):
        self.stopping = False
        _stop_at_closed_socket(self)
        # Self-heal a reload that skipped `_unload` (seen with some
        # Decky Loader plugin-update paths, which can re-run `_main`
        # without reliably calling `_unload` first): without this, the
        # previous engine subprocess would be orphaned — still holding
        # its own binary open — rather than stopped, which is exactly
        # the condition that makes a *subsequent* file overwrite of that
        # same still-running binary fail with ETXTBSY ("text file
        # busy"). Stopping whatever is already running before replacing
        # `self.backend` means a stray process never survives a reload.
        if self.backend is not None:
            self.backend.stop()
        machine = platform.machine()
        binary_name = ENGINE_BINARIES.get(machine)
        if binary_name is None:
            # A machine with no engine binary. `backend` stays None: every
            # call then answers unsupported_architecture (see _rpc and
            # get_status), and no process is ever spawned to fail weirdly.
            self.backend = None
            self.unsupported_machine = machine
            decky.logger.warning(
                "Machine %s has no engine binary; WoWDeck will not start here", machine
            )
            return
        binary = os.path.join(decky.DECKY_PLUGIN_DIR, "bin", binary_name)
        self.backend = BackendProcess(binary)
        self.unsupported_machine = None
        decky.logger.info("Machine %s: engine binary %s", machine, binary_name)
        decky.logger.info("WoWDeck Addon Manager loaded (plugin dir: %s)", decky.DECKY_PLUGIN_DIR)

    # Decky's shutdown hooks must not suspend: see BackendProcess.stop.
    async def _unload(self):
        self.stopping = True
        if self.backend is not None:
            self.backend.stop()
        decky.logger.info("WoWDeck Addon Manager unloaded")

    async def _uninstall(self):
        if self.backend is not None:
            self.backend.stop()

    # ---- RPC surface (called from the frontend via @decky/api) ----

    def _unsupported_architecture_error(self) -> BackendError:
        machine = self.unsupported_machine or platform.machine()
        return BackendError(
            UNSUPPORTED_ARCHITECTURE,
            f"WoWDeck doesn't run on {machine} devices.",
        )

    def _require_backend(self) -> BackendProcess:
        """The engine supervisor, or the unsupported-machine error.

        A machine with no engine binary leaves `backend` None for the
        plugin's whole lifetime; every engine call reports that instead.
        """
        if self.backend is None:
            raise self._unsupported_architecture_error()
        return self.backend

    async def _rpc(self, method: str, params: dict[str, Any] | None = None) -> Any:
        """Engine call whose failure is returned, not raised.

        Decky replaces any exception raised by a plugin method with the
        generic text "Python Exception" before it reaches the frontend, so
        the engine's real message would be lost. A failure is returned as
        {"__error": {"code", "message"}} and rethrown by src/services/backend.ts.
        """
        try:
            return await self._require_backend().request(method, params)
        except BackendError as exc:
            return {"__error": {"code": exc.code, "message": exc.message}}

    async def rpc(self, method: str, params: dict[str, Any] | None = None) -> Any:
        """Forward any engine method unchanged (contracts.ts MethodMap).

        The engine answers an unknown method with method_not_found. A
        non-string method is refused here: the engine would drop the line
        and the call would wait for the request timeout.
        """
        if not isinstance(method, str):
            return {"__error": {"code": "invalid_request", "message": "method must be a string"}}
        return await self._rpc(method, params)

    async def get_status(self) -> dict[str, Any]:
        """Backend health probe. Never raises for a dead engine."""
        try:
            result = await self._require_backend().request("system.getStatus")
            return {"ok": True, **result}
        except BackendError as exc:
            return {"ok": False, "code": exc.code, "message": exc.message}

    async def recover_releases(self) -> dict[str, Any]:
        """The Recovery screen's check: GitHub's latest release and its
        release list, asked once each without the engine. Never raises; a
        list that could not be read is None.
        """
        latest_url = os.environ.get("WOWDECK_RELEASES_URL") or RECOVERY_RELEASES_URL
        list_url = re.sub(r"/latest$", "", latest_url) + "?per_page=100"
        latest_raw, list_raw = await asyncio.gather(
            _in_abandonable_thread(_ask_github, latest_url),
            _in_abandonable_thread(_ask_github, list_url),
        )
        retry_ats = [
            raw.retry_at
            for raw in (latest_raw, list_raw)
            if isinstance(raw, _Unanswered) and raw.retry_at is not None
        ]
        latest = None
        if not isinstance(latest_raw, _Unanswered):
            release = _recovery_release(latest_raw)
            latest = [release] if release is not None else []
        releases = None
        if not isinstance(list_raw, _Unanswered):
            items = list_raw if isinstance(list_raw, list) else []
            releases = [r for r in map(_recovery_release, items) if r is not None]
        assets: dict[str, tuple[str, str | None]] = {}
        for release in (latest or []) + (releases or []):
            if release["zip"] is not None:
                assets[release["zip"]["url"]] = (release["tag"], release["zip"]["digest"])
        self.recovery_assets = assets
        return {
            "current": getattr(decky, "DECKY_PLUGIN_VERSION", None) or None,
            "latest": latest,
            "releases": releases,
            "retryAt": max(retry_ats) if retry_ats else None,
        }

    async def recover_stage(self, url: str, version: str, digest: str) -> dict[str, Any]:
        """Stages a build recover_releases listed, verified by
        recovery_updater.py, for Decky's installer. Writes no engine
        settings: the installed build then picks its update channel on its
        first start. Never raises.
        """
        listed = (self.recovery_assets or {}).get(url) if isinstance(url, str) else None
        if (
            listed is None
            or listed[1] != digest
            or not isinstance(version, str)
            or listed[0].strip().removeprefix("v") != version
        ):
            return {"ok": False, "message": RECOVERY_STAGE_FAILED}
        if self.recovery_staging:
            return {"ok": False, "message": "An update is already being prepared"}
        self.recovery_staging = True
        try:
            temp_dir = self.recovery_temp_dir or tempfile.gettempdir()
            await asyncio.to_thread(_sweep_recovery_files, temp_dir)
            staged = await _recovery_updater().stage(url, version, digest, temp_dir=temp_dir)
        except Exception as exc:  # recovery_updater's errors carry no URL
            decky.logger.warning("Recovery staging failed: %s", exc)
            return {"ok": False, "message": RECOVERY_STAGE_FAILED}
        finally:
            self.recovery_staging = False
        decky.logger.info("Recovery staged WoWDeck %s for Decky's installer", staged["version"])
        return {
            "ok": True,
            "artifact": "file://" + staged["path"],
            "version": staged["version"],
            "sha256": staged["sha256"],
        }

    async def read_text_file(self, path: str) -> dict[str, Any]:
        """Reads a small text file the user explicitly picked via Decky's
        own openFilePicker — Import Addon List's "load from file" option.
        Pure filesystem I/O, so this lives here rather than round-
        tripping through the engine."""
        try:
            if not os.path.isfile(path):
                return {"ok": False, "content": None, "message": "not a file"}
            if os.path.getsize(path) > MAX_TEXT_FILE_BYTES:
                return {"ok": False, "content": None, "message": "file is too large"}
            with open(path, "r", encoding="utf-8", errors="replace") as f:
                return {"ok": True, "content": f.read(), "message": ""}
        except OSError as exc:
            return {"ok": False, "content": None, "message": str(exc)}

    async def save_text_file(self, directory: str, filename: str, content: str) -> dict[str, Any]:
        """Writes `content` as a new file named `filename` inside
        `directory` (the folder the user picked via openFilePicker) for
        Export Addon List's "Save to file". Never overwrites an existing
        file: if `filename` is already taken, appends " (n)" before the
        extension and retries, incrementing n — the same convention
        GNOME/KDE file managers use when saving a file that would
        otherwise collide."""
        try:
            if not os.path.isdir(directory):
                return {"ok": False, "path": None, "message": "not a directory"}
            if len(content) > MAX_TEXT_FILE_BYTES:
                return {"ok": False, "path": None, "message": "export is too large to save"}
            safe_name = os.path.basename(filename.strip()) or "wowdeck-addons-export.txt"
            stem, ext = os.path.splitext(safe_name)
            candidate = os.path.join(directory, safe_name)
            n = 1
            while os.path.exists(candidate):
                candidate = os.path.join(directory, f"{stem} ({n}){ext}")
                n += 1
            with open(candidate, "w", encoding="utf-8") as f:
                f.write(content)
            return {"ok": True, "path": candidate, "message": ""}
        except OSError as exc:
            return {"ok": False, "path": None, "message": str(exc)}
