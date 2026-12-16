#!/usr/bin/env python3
"""runner: a tenant machine. Connects OUT to the control plane (WebSocket, TLS) and runs the commands it sends.
Only the Python standard library, so it runs on any Linux with python3. Config: /etc/app-runner/runner.json {"url": ...}."""
import base64, json, os, socket, ssl, struct, subprocess, sys, threading, time, urllib.parse

CONF = json.load(open(os.environ.get("RUNNER_CONF", "/etc/app-runner/runner.json")))
HOME = os.path.expanduser("~")


class WS:
    def __init__(self, url):
        u = urllib.parse.urlparse(url)
        raw = socket.create_connection((u.hostname, u.port or 443), timeout=30)
        self.s = ssl.create_default_context().wrap_socket(raw, server_hostname=u.hostname)
        key = base64.b64encode(os.urandom(16)).decode()
        path = u.path + ("?" + u.query if u.query else "")
        req = f"GET {path} HTTP/1.1\r\nHost: {u.hostname}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\nUser-Agent: app-runner/1\r\n\r\n"
        self.s.sendall(req.encode())
        head = b""
        while b"\r\n\r\n" not in head:
            c = self.s.recv(1)
            if not c:
                raise IOError("closed during handshake")
            head += c
        if b" 101 " not in head.split(b"\r\n")[0]:
            raise IOError("handshake refused: " + head.split(b"\r\n")[0].decode(errors="replace"))
        self.s.settimeout(None)
        self.lock = threading.Lock()

    def _read(self, n):
        b = b""
        while len(b) < n:
            c = self.s.recv(n - len(b))
            if not c:
                raise IOError("closed")
            b += c
        return b

    def send(self, data, op=1):
        if isinstance(data, str):
            data = data.encode()
        n = len(data)
        head = bytes([0x80 | op])
        if n < 126:
            head += bytes([0x80 | n])
        elif n < 65536:
            head += bytes([0x80 | 126]) + struct.pack(">H", n)
        else:
            head += bytes([0x80 | 127]) + struct.pack(">Q", n)
        mask = os.urandom(4)
        body = bytes(b ^ mask[i % 4] for i, b in enumerate(data))
        with self.lock:
            self.s.sendall(head + mask + body)

    def recv(self):
        msg = b""
        while True:
            a, b = self._read(2)
            fin, op, n = a & 0x80, a & 0x0F, b & 0x7F
            if n == 126:
                n = struct.unpack(">H", self._read(2))[0]
            elif n == 127:
                n = struct.unpack(">Q", self._read(8))[0]
            mask = self._read(4) if b & 0x80 else None
            data = self._read(n)
            if mask:
                data = bytes(x ^ mask[i % 4] for i, x in enumerate(data))
            if op == 8:
                raise IOError("closed by server")
            if op == 9:
                self.send(data, 10)
                continue
            if op == 10:
                continue
            msg += data
            if fin:
                return msg.decode(errors="replace")


def run(m):
    try:
        p = subprocess.run(m["cmd"], shell=True, executable="/bin/bash", cwd=m.get("cwd") or HOME, input=m.get("stdin"),
                           capture_output=True, text=True, timeout=m.get("timeout", 120))
        out, code = (p.stdout or "") + (p.stderr or ""), p.returncode
    except subprocess.TimeoutExpired as e:
        out, code = ((e.stdout or b"").decode(errors="replace") if isinstance(e.stdout, bytes) else (e.stdout or "")) + "\n[timeout]", -1
    except Exception as e:
        out, code = f"[runner error] {e}", -2
    limit = m.get("limit", 60000)
    if len(out) > limit:
        out = out[: limit // 4] + f"\n... [{len(out) - limit} chars cut] ...\n" + out[-(limit * 3 // 4):]
    reply(json.dumps({"id": m["id"], "code": code, "out": out}))


# The socket a command arrived on can be gone when it ends (a reconnect while Claude Code ran for minutes, 2026-12-11):
# a result goes on the socket open now, and one that cannot be sent waits here until the next connection sends it.
CUR = {"ws": None}
HELD = []
HELD_LOCK = threading.Lock()


def reply(msg):
    ws = CUR["ws"]
    try:
        if ws is None:
            raise IOError("no connection")
        ws.send(msg)
    except Exception:
        with HELD_LOCK:
            HELD.append(msg)


def flush(ws):
    with HELD_LOCK:
        while HELD:
            ws.send(HELD[0])
            HELD.pop(0)


def main():
    while True:
        try:
            ws = WS(CONF["url"])
            ws.send(json.dumps({"hello": socket.gethostname(), "user": os.environ.get("USER") or str(os.getuid()), "version": 1}))
            CUR["ws"] = ws
            flush(ws)
            def beat():
                while True:
                    time.sleep(25)
                    ws.send(json.dumps({"beat": int(time.time())}))
            threading.Thread(target=beat, daemon=True).start()
            while True:
                m = json.loads(ws.recv())
                if "cmd" in m and "id" in m:
                    threading.Thread(target=run, args=(m,), daemon=True).start()
        except Exception as e:
            CUR["ws"] = None
            print("reconnect:", e, file=sys.stderr, flush=True)
            time.sleep(3)


if __name__ == "__main__":
    main()
