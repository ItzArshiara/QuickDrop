import { readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { spawnSync } from "node:child_process";

const html = readFileSync("index.html", "utf8");
const matches = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)];
if (!matches.length) throw new Error("No inline application script found in index.html");

for (let i = 0; i < matches.length; i++) {
  const temp = "quickdrop-inline-" + i + ".mjs";
  writeFileSync(temp, matches[i][1]);
  const check = spawnSync(process.execPath, ["--check", temp], { encoding: "utf8" });
  unlinkSync(temp);
  if (check.status !== 0) {
    process.stderr.write(check.stderr || check.stdout);
    process.exit(check.status || 1);
  }
}

for (const file of [
  "index.html",
  "share.html",
  "email-confirm.html",
  "sw.js",
  "manifest.webmanifest",
  "supabase/functions/quickdrop-api/index.ts",
  "supabase/functions/quickdrop-share/index.ts",
  "supabase/functions/quickdrop-cleanup/index.ts",
  "supabase/migrations/20261226090000_quickdrop_library_devices_activity_sharing.sql"
]) {
  readFileSync(file);
}

console.log("QuickDrop shell files and inline JavaScript syntax look good.");
