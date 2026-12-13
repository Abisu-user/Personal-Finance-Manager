/**
 * Cloudflare 版建置：Next.js 靜態輸出到 out/（PFM_TARGET=cloudflare，見 next.config.ts），
 * 再寫入 out/_headers（靜態資源的標頭；Vercel 版由 next.config.ts 的 headers() 設定）。
 * 不影響 Vercel 版：npm run build 照舊。
 */
import { execSync } from "node:child_process";
import { copyFileSync, existsSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { rm } from "node:fs/promises";

const env = { ...process.env, PFM_TARGET: "cloudflare" };
// fs.rmSync 在 Node 24 遇到中文路徑會直接結束程序（本專案路徑含中文），改用非同步版本
await rm("out", { recursive: true, force: true });
execSync("node scripts/build-sw.mjs", { stdio: "inherit", env });
execSync("npx next build", { stdio: "inherit", env });

// 分段預先載入檔：Next.js 靜態輸出寫成 X/__next.a/b/__PAGE__.txt，但用戶端導覽時要求的是 X/__next.a.b.__PAGE__.txt。
// 找不到時會退回下載整頁資料（多一次 404、較慢，偶爾讓頁面切換逾時），所以另外放一份用戶端要求的檔名。
let segments = 0;
for (const entry of readdirSync("out", { recursive: true, withFileTypes: true })) {
  if (!entry.isFile() || !entry.name.endsWith(".txt")) continue;
  const full = join(entry.parentPath, entry.name);
  const parts = relative("out", full).split(sep);
  const i = parts.findIndex((p) => p.startsWith("__next."));
  if (i < 0 || i === parts.length - 1) continue; // 已經是平的檔名
  const flat = join("out", ...parts.slice(0, i), parts.slice(i).join("."));
  if (!existsSync(flat)) {
    copyFileSync(full, flat);
    segments++;
  }
}
console.log(`[cloudflare] 補上 ${segments} 個分段預先載入檔名`);

// PWA manifest：與 Vercel 版同一個來源（src/app/manifest.ts；Node 直接執行 TypeScript，型別會被移除）
const { default: manifest } = await import(new URL("../src/app/manifest.ts", import.meta.url).href);
writeFileSync("out/manifest.webmanifest", JSON.stringify(manifest()));

const headers = `/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  X-Frame-Options: DENY

/sw.js
  Cache-Control: no-cache, no-store, must-revalidate
  Service-Worker-Allowed: /

/manifest.webmanifest
  Content-Type: application/manifest+json

/_next/static/*
  Cache-Control: public, max-age=31536000, immutable
`;
writeFileSync("out/_headers", headers);
for (const f of ["index.html", "404.html", "sw.js", "manifest.webmanifest"]) {
  if (!existsSync(`out/${f}`)) throw new Error(`靜態輸出缺少 out/${f}`);
}
console.log("[cloudflare] out/ 已完成，含 _headers");
