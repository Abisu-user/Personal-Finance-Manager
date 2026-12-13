import { defineConfig, devices } from "@playwright/test";

/**
 * E2E 測試。預設使用電腦已安裝的 Microsoft Edge（channel: msedge），不需另外下載瀏覽器。
 * 其他環境可設定 PW_CHANNEL=chrome，或先執行 `npx playwright install chromium` 再設 PW_CHANNEL=chromium。
 * 測試會先執行 production build，再以 next start 在 3199 埠啟動（不重用已在執行的伺服器，確保測到最新版本）。
 * PW_TARGET=cloudflare：改測 Cloudflare 版（靜態輸出＋Worker），以 wrangler dev（本機 Cloudflare 執行環境 workerd）啟動。
 */
const cloudflare = process.env.PW_TARGET === "cloudflare";
const channel = process.env.PW_CHANNEL || "msedge";
const browser = channel === "chromium" ? {} : { channel };

const phone = (width: number, height = 800) => ({
  ...devices["Desktop Chrome"],
  ...browser,
  viewport: { width, height },
  isMobile: false,
  hasTouch: true,
});

export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: true,
  retries: 0,
  reporter: [["list"]],
  use: { baseURL: "http://localhost:3199", locale: "zh-TW", timezoneId: "Asia/Taipei", serviceWorkers: "block" },
  webServer: {
    command: cloudflare
      ? "npm run cf:build && npx wrangler dev --port 3199 --env-file .env.local"
      : "npm run build && npx next start -p 3199",
    url: "http://localhost:3199",
    reuseExistingServer: false,
    timeout: 300_000,
  },
  projects: [
    { name: "w320", use: phone(320, 640) },
    { name: "w375", use: phone(375, 812) },
    { name: "w390", use: phone(390, 844) },
    { name: "w393", use: phone(393, 852) },
    { name: "w430", use: phone(430, 932) },
    { name: "desktop", use: { ...devices["Desktop Chrome"], ...browser, viewport: { width: 1280, height: 800 } } },
  ],
});
