"""Exercise the Finder bundle and the real updater against two local signed builds."""
import fcntl
import http.server
import json
import os
from pathlib import Path
import plistlib
import shutil
import sqlite3
import subprocess
import tempfile
import threading
import time


ROOT = Path(__file__).resolve().parents[1]
CONTEXT = ROOT / ".context"
CONTEXT.mkdir(exist_ok=True)
WORK = Path(tempfile.mkdtemp(prefix="update-qa.", dir=CONTEXT))
CLI = ROOT / "node_modules/.bin/tauri"
CONFIG = json.loads((ROOT / "src-tauri/tauri.conf.json").read_text())
OLD = CONFIG["version"] + "-qa.1"
NEW = CONFIG["version"] + "-qa.2"
NAME = "NAC Update QA"
BUNDLE = ROOT / "src-tauri/target/release/bundle/macos" / (NAME + ".app")
INSTALL = WORK / "installed" / BUNDLE.name


class Feed(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.server.requests.append(self.path)
        if self.headers.get("Authorization"):
            self.send_error(403)
            return
        if self.server.offline:
            self.send_error(503)
            return
        if self.path == "/latest.json":
            data = self.server.manifest
        elif self.path == "/NAC.app.tar.gz":
            data = self.server.archive
            if self.server.damaged:
                data = data[:100]
        else:
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *args):
        pass


def build(feed, keydir):
    key = Path(keydir) / "qa.key"
    subprocess.run([CLI, "signer", "generate", "--ci", "-p", "", "-w", key],
                   check=True, stdout=subprocess.DEVNULL)
    endpoint = "http://127.0.0.1:" + str(feed.server_port)
    config = {
        "identifier": "dev.nac.qa",
        "productName": NAME,
        "plugins": {"updater": {"endpoints": [endpoint + "/latest.json"],
                                "pubkey": key.with_suffix(".key.pub").read_text().strip(),
                                "dangerousInsecureTransportProtocol": True}},
    }
    for version in [NEW, OLD]:
        config["version"] = version
        config["bundle"] = {"createUpdaterArtifacts": version == NEW}
        subprocess.run([CLI, "build", "--ci", "--bundles", "app", "--features", "desktop-qa",
                        "--config", json.dumps(config)], cwd=ROOT, check=True,
                       env=dict(os.environ, TAURI_SIGNING_PRIVATE_KEY=str(key),
                                TAURI_SIGNING_PRIVATE_KEY_PASSWORD=""))
        if version == NEW:
            archive = BUNDLE.with_suffix(".app.tar.gz")
            feed.archive = archive.read_bytes()
            signature = Path(str(archive) + ".sig").read_text().strip()
            asset = {"url": endpoint + "/NAC.app.tar.gz", "signature": signature}
            feed.manifest = json.dumps({"version": version, "platforms": {
                "darwin-aarch64": asset, "darwin-x86_64": asset}}).encode()


def wait_for(check, message):
    deadline = time.monotonic() + 45
    while time.monotonic() < deadline:
        result = check()
        if result:
            return result
        time.sleep(.1)
    raise RuntimeError(message)


def unlocked(path):
    with path.open("r") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return False
        return True


def launch(data, scenario, expected):
    result = data / "result.json"
    result.unlink(missing_ok=True)
    (data / "qa-quit").unlink(missing_ok=True)
    (data / "qa-update-scenario").write_text(scenario)
    subprocess.run(["open", "-n", "--env", "NAC_DATA_DIR=" + str(data), INSTALL], check=True)
    try:
        if scenario != "offline-relaunch":
            # Drive this window as if the user opened it from Finder. The ready
            # probe waits for WKWebView to draw. Let updater relaunches focus themselves.
            wait_for((data / "app.lock").exists, "Fixture app did not launch")
            subprocess.run(["open", INSTALL], check=True)
        wait_for(result.exists, scenario + ": app did not report a result")
        receipt = json.loads(result.read_text())
        assert receipt.get("ok") and receipt.get("version") == expected, receipt
        with (INSTALL / "Contents/Info.plist").open("rb") as plist:
            assert plistlib.load(plist)["CFBundleShortVersionString"] == expected
    finally:
        (data / "qa-quit").touch()
    wait_for(lambda: unlocked(data / "app.lock"), "App did not quit")


def run(feed):
    INSTALL.parent.mkdir()
    for scenario, mode in [("manual-idle", "manual"), ("notify", "notify"),
                           ("bad-signature", "manual"), ("disable", "auto"),
                           ("auto", "auto"), ("manual-install", "manual")]:
        if INSTALL.exists():
            shutil.rmtree(INSTALL)
        subprocess.run(["ditto", BUNDLE, INSTALL], check=True)
        data = WORK / scenario
        data.mkdir()
        with sqlite3.connect(data / "workspace.sqlite3") as db:
            db.execute("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT NOT NULL)")
            db.executemany("INSERT INTO settings VALUES(?,?)",
                           [("language", "zh-Hant"), ("onboarding", "1"), ("update_mode", mode)])
            feed.requests.clear()
            feed.offline = False
            feed.damaged = scenario == "bad-signature"
            db.commit()
            launch(data, scenario, NEW if scenario == "manual-install" else OLD)
            if scenario == "manual-idle":
                assert not feed.requests, feed.requests
            elif scenario == "notify":
                assert feed.requests == ["/latest.json"], feed.requests
                wait_for((data / "update-available.png").is_file, "Missing update screenshot")
                shutil.copy(data / "update-available.png", CONTEXT / "update-available.png")
            else:
                assert "/NAC.app.tar.gz" in feed.requests, feed.requests
            staged = db.execute("SELECT count(*) FROM pending_update").fetchone()[0]
            assert staged == int(scenario == "auto"), (scenario, staged)
            if scenario == "auto":
                feed.offline = True
                feed.requests.clear()
                launch(data, "offline-relaunch", NEW)
                assert "/NAC.app.tar.gz" not in feed.requests
                assert db.execute("SELECT count(*) FROM pending_update").fetchone()[0] == 0
            print(scenario + " passed", flush=True)


if __name__ == "__main__":
    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Feed) as server:
        server.requests = []
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            with tempfile.TemporaryDirectory() as keydir:
                build(server, keydir)
            run(server)
        finally:
            server.shutdown()
