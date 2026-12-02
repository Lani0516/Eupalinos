import { createHash } from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile, access, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const workspace = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const preview = join(workspace, ".context/preview");
const data = join(preview, "data");
const identifier =
  "dev.eupalinos.preview." +
  createHash("sha256").update(workspace).digest("hex").slice(0, 12);
const builtApp = join(
  workspace,
  "src-tauri/target/release/bundle/macos/Eupalinos Preview.app",
);
const app = join(preview, "Eupalinos Preview.app");
const baseConfig = JSON.parse(
  await readFile(join(workspace, "src-tauri/tauri.conf.json"), "utf8"),
);
const config = join(preview, "tauri.json");
const run = (command, args, options = {}) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: workspace,
      stdio: "inherit",
      ...options,
    });
    child.on("error", reject);
    child.on("exit", (code) =>
      code === 0 ? resolve() : reject(Error(`${command} exited with ${code}`)),
    );
  });

if (process.platform !== "darwin")
  throw Error("The local preview requires macOS.");
await mkdir(data, { recursive: true });
await writeFile(
  config,
  JSON.stringify({
    productName: "Eupalinos Preview",
    identifier,
    app: {
      windows: baseConfig.app.windows.map((window) => ({
        ...window,
        title: "Eupalinos Preview",
      })),
    },
    plugins: { updater: { endpoints: [] } },
  }),
);

// Copy only presentation/model preferences, never chats, credentials, workspace
// locations or running sessions. SQLite reads committed WAL data consistently.
await run("python3", [
  "-c",
  `
import pathlib, sqlite3, sys
target = pathlib.Path(sys.argv[1]) / 'workspace.sqlite3'
if not target.exists():
    dest = sqlite3.connect(target)
    dest.execute('CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT NOT NULL)')
    source = pathlib.Path.home() / 'Library/Application Support/dev.nac.desktop/workspace.sqlite3'
    allowed = {'theme','language','motion','model_presets','model_codex','model_claude','model_cursor','model_opencode','effort','provider','codex','claude','cursor','opencode','send_key','long_paste','usage_strip','rainbow'}
    if source.is_file():
        origin = sqlite3.connect(source.as_uri() + '?mode=ro', uri=True)
        rows = origin.execute('SELECT key,value FROM settings WHERE key IN (' + ','.join('?' for _ in allowed) + ')', tuple(allowed)).fetchall()
        dest.executemany('INSERT OR REPLACE INTO settings VALUES(?,?)', rows)
        origin.close()
    dest.executemany('INSERT OR REPLACE INTO settings VALUES(?,?)', [('onboarding','1'),('update_mode','off')])
    dest.commit()
    dest.close()
`,
  data,
]);
await access(join(workspace, "node_modules/.bin/tauri")).catch(() =>
  run("npm", ["ci"]),
);
await run(join(workspace, "node_modules/.bin/tauri"), [
  "build",
  "--bundles",
  "app",
  "--config",
  config,
]);
await run("/usr/bin/codesign", ["--verify", "--strict", "--deep", builtApp]);

let pid = "";
try {
  pid = execFileSync("/usr/sbin/lsof", ["-t", join(data, "app.lock")], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
} catch {}
if (pid) {
  const processes = execFileSync("/bin/ps", ["-axo", "pid=,ppid=,comm="], {
    encoding: "utf8",
  })
    .trim()
    .split("\n")
    .map((line) => {
      const match = line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/);
      return match && { pid: match[1], parent: match[2], command: match[3] };
    })
    .filter(Boolean);
  const current = processes.find((p) => p.pid === pid);
  if (!current?.command.startsWith(app + "/"))
    throw Error(
      "The preview profile is busy in another process. Close that preview before rebuilding.",
    );
  const descendants = new Set([pid]);
  for (let i = 0; i < processes.length; i++)
    for (const p of processes)
      if (descendants.has(p.parent)) descendants.add(p.pid);
  const commands = processes.filter(
    (p) =>
      p.pid !== pid && descendants.has(p.pid) && !p.command.includes("WebKit"),
  );
  if (commands.length)
    throw Error(
      "This preview has an agent or terminal process open. Close its terminal sessions and finish its agents before running npm run preview again.",
    );
  await run("/usr/bin/osascript", [
    "-e",
    `tell application id "${identifier}" to quit`,
  ]);
  for (let i = 0; i < 50; i++) {
    try {
      process.kill(Number(pid), 0);
    } catch {
      pid = "";
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (pid)
    throw Error(
      "The previous preview has not closed. Close Eupalinos Preview and retry.",
    );
}
await rm(app, { recursive: true, force: true });
await run("/usr/bin/ditto", [builtApp, app]);
await run("/usr/bin/open", [
  "-n",
  "--env",
  `NAC_DATA_DIR=${data}`,
  "--stdout",
  join(preview, "stdout.log"),
  "--stderr",
  join(preview, "stderr.log"),
  app,
]);
let launched = "";
for (let i = 0; i < 100; i++) {
  try {
    launched = execFileSync("/usr/sbin/lsof", ["-t", join(data, "app.lock")], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {}
  if (launched) break;
  await new Promise((resolve) => setTimeout(resolve, 100));
}
if (!launched)
  throw Error(
    "Preview did not acquire its data lock. Check .context/preview/stderr.log.",
  );
const executable = execFileSync("/bin/ps", ["-p", launched, "-o", "comm="], {
  encoding: "utf8",
}).trim();
if (!executable.startsWith(app + "/"))
  throw Error("The launched process is not this workspace's preview.");
const metadata = JSON.parse(
  await readFile(join(workspace, "src-tauri/tauri.conf.json"), "utf8"),
);
await writeFile(
  join(preview, "last-launch.json"),
  JSON.stringify(
    {
      app,
      identifier,
      data,
      pid: Number(launched),
      version: metadata.version,
      executable,
      openedAt: new Date().toISOString(),
    },
    null,
    2,
  ),
);
console.log(
  `Opened Eupalinos Preview (${metadata.version})\n${app}\nProfile: ${data}\nPID: ${launched}`,
);
