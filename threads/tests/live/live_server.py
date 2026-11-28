"""Keeps a live check's Claude Code session off the threads server the person uses.

A session that loads the threads plugin runs `threads-server follow`, which makes sure a server of its
version or a newer one runs on THREADS_PORT (7402 by default), asking an older one there to make way. A
check that loaded a newer copy of the plugin on that port would replace the person's server with one
run from the copy under test. So a check starts its session with THREADS_PORT set to a scratch port
(`Isolated.tmux_env`), and after the run stops the scratch server and makes sure the server on 7402
is the one it found there, by version and by the process listening. It only reads 7402, with GET.

    with live_server.Isolated() as isolated:
        tmux("new-session", ..., *isolated.tmux_env, cmd)
        ...
    if isolated.problem: ...
"""

import json
import socket
import subprocess
import time
import urllib.request

LIVE_PORT = 7402


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def local(port, path, body=None):
    """The JSON a server on 127.0.0.1 answers, or None. A body makes it a POST."""
    request = urllib.request.Request(
        f"http://127.0.0.1:{port}{path}",
        data=json.dumps(body).encode() if body is not None else None,
        headers={"Content-Type": "application/json"} if body is not None else {},
    )
    try:
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open(request, timeout=5) as r:
            return json.loads(r.read())
    except (OSError, ValueError):
        return None


def listener(port):
    """The pid of the process listening on 127.0.0.1:port, or None."""
    try:
        out = subprocess.run(
            ["ss", "-Hltnp", f"sport = :{port}"], capture_output=True, text=True, timeout=5
        ).stdout
    except (OSError, subprocess.SubprocessError):
        return None
    for line in out.splitlines():
        if "127.0.0.1:" in line and "pid=" in line:
            return int(line.split("pid=", 1)[1].split(",", 1)[0])
    return None


def live():
    """What runs on the live port: its version and its listening pid."""
    found = local(LIVE_PORT, "/api/version")
    return (found.get("version") if isinstance(found, dict) else None), listener(LIVE_PORT)


class Isolated:
    def __init__(self, keep=False):
        self.port, self.keep, self.problem = free_port(), keep, None
        # tmux passes the variable to the session's command, so Claude Code, its follower and the server
        # the follower starts all have it.
        self.tmux_env = ["-e", f"THREADS_PORT={self.port}"]

    def __enter__(self):
        self.before = live()
        return self

    def __exit__(self, *exc):
        if self.keep:
            print(f"the run's threads server stays on port {self.port}")
        else:
            self.stop()
        after = live()
        if after != self.before:
            self.problem = (
                f"the threads server on port {LIVE_PORT} changed during the run: version and pid"
                f" {self.before} before, {after} after. The run should not reach it; another session"
                " starting a newer threads can also change it."
            )
            print(f"FAIL: {self.problem}")
        else:
            print(f"ok: the threads server on port {LIVE_PORT} is the one found before the run")
        return False

    def stop(self):
        """Stops the run's own server, which the person's sessions would otherwise keep running."""
        for _ in range(3):
            if local(self.port, "/api/version") is None:
                time.sleep(1)
                if local(self.port, "/api/version") is None:
                    return
            # A server makes way for a newer version: none is newer than this.
            local(self.port, "/api/quit", {"for": "999999"})
            time.sleep(1)
