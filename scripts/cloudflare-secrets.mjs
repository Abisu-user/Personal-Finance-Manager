/**
 * 把 Worker 需要的設定（Supabase 網址與 anon/publishable key）從 .env.local 設為 Cloudflare Worker Secret。
 * 只傳這兩個公開設定；不印出任何值；暫存檔用完立即刪除。Service Role Key 絕不使用。
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const KEYS = ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY"];
const env = Object.fromEntries(
  readFileSync(".env.local", "utf8")
    .split(/\r?\n/)
    .map((l) => /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(l))
    .filter(Boolean)
    .map((m) => [m[1], m[2].replace(/^["']|["']$/g, "")]),
);
const missing = KEYS.filter((k) => !env[k]);
if (missing.length) throw new Error(`.env.local 缺少：${missing.join("、")}`);

const dir = mkdtempSync(join(tmpdir(), "pfm-cf-"));
const file = join(dir, "secrets.json");
try {
  writeFileSync(file, JSON.stringify(Object.fromEntries(KEYS.map((k) => [k, env[k]]))), { mode: 0o600 });
  execFileSync(process.platform === "win32" ? "npx.cmd" : "npx", ["wrangler", "secret", "bulk", file], { stdio: "inherit", shell: process.platform === "win32" });
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log(`[cloudflare] 已設定 Worker Secret：${KEYS.join("、")}`);
