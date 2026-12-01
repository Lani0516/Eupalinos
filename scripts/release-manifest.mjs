import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const dir = process.argv[2];
const config = JSON.parse(await readFile("src-tauri/tauri.conf.json", "utf8"));
const version = process.argv[3] ?? config.version;
const archive = "NAC.app.tar.gz";
const endpoint = new URL(config.plugins.updater.endpoints[0]);
const asset = {
  url: new URL("../../download/v" + version + "/" + archive, endpoint).href,
  signature: (await readFile(join(dir, archive + ".sig"), "utf8")).trim(),
};
await writeFile(
  join(dir, "latest.json"),
  JSON.stringify(
    {
      version,
      build: process.env.NAC_RELEASE_BUILD,
      notes: process.env.NAC_RELEASE_NOTES
        ? await readFile(process.env.NAC_RELEASE_NOTES, "utf8")
        : undefined,
      pub_date: new Date().toISOString(),
      platforms: { "darwin-aarch64": asset, "darwin-x86_64": asset },
    },
    null,
    2,
  ) + "\n",
);
