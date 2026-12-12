import { readFileSync, writeFileSync } from "node:fs";
import { execSync } from "node:child_process";

let id = new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
try {
  id += "-" + execSync("git rev-parse --short HEAD", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
} catch {
  /* 無 git 時只用時間 */
}
const src = readFileSync(new URL("./sw.template.js", import.meta.url), "utf8");
writeFileSync(new URL("../public/sw.js", import.meta.url), src.replace("__BUILD_ID__", id));
console.log(`[sw] public/sw.js version ${id}`);
