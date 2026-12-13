import type { NextConfig } from "next";

/**
 * PFM_TARGET=cloudflare（npm run cf:build）：靜態輸出到 out/，由 Cloudflare 靜態資源提供。
 * - 所有頁面本來就在用戶端開啟本機資料庫後才渲染，伺服器只產生靜態殼層，所以靜態輸出不會少功能。
 * - 靜態輸出不支援 Cache Components／Partial Prefetching（見 Next.js static-exports 文件），此模式關閉。
 * - pageExtensions 只取 .tsx：排除 src/app/api 的 route.ts（Cloudflare 版的 API 在 cloudflare/worker.ts，共用相同程式），
 *   以及 app/manifest.ts（改由建置腳本從同一個檔案產生 out/manifest.webmanifest，layout.tsx 連結它）。
 * - 標頭改由 out/_headers 與 Worker 設定（scripts/build-cloudflare.mjs）。
 * 未設定時（Vercel、本機開發、E2E）行為完全不變。
 */
const cloudflare = process.env.PFM_TARGET === "cloudflare";

const nextConfig: NextConfig = {
  ...(cloudflare
    ? { output: "export" as const, pageExtensions: ["tsx"], cacheComponents: false, partialPrefetching: false }
    : { cacheComponents: true, partialPrefetching: true }),
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  // Cloudflare 版的標頭在 out/_headers 與 Worker（靜態輸出不支援 headers()）
  ...(cloudflare ? {} : { headers }),
};

async function headers() {
  return [
    {
      source: "/sw.js",
      headers: [
        { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
        { key: "Service-Worker-Allowed", value: "/" },
      ],
    },
    {
      // 財務 API 不得進入公共快取
      source: "/api/:path*",
      headers: [{ key: "Cache-Control", value: "private, no-store" }],
    },
    {
      source: "/:path*",
      headers: [
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        { key: "X-Frame-Options", value: "DENY" },
      ],
    },
  ];
}

export default nextConfig;
