import type { Metadata, Viewport } from "next";
import "@fontsource/ibm-plex-sans/latin-400.css";
import "@fontsource/ibm-plex-sans/latin-500.css";
import "@fontsource/ibm-plex-sans/latin-600.css";
import "./globals.css";
import { AppProvider } from "@/components/providers/app-provider";
import { ToastProvider } from "@/components/ui/toast";
import { AppShell } from "@/components/layout/app-shell";
import { ServiceWorkerRegister } from "@/components/layout/sw-register";
import { themeInitScript } from "@/lib/utils/theme";

export const metadata: Metadata = {
  title: { default: "Personal Finance Manager", template: "%s｜Personal Finance" },
  description: "個人記帳、財務管理與投資資產追蹤",
  applicationName: "Personal Finance",
  appleWebApp: { capable: true, title: "記帳", statusBarStyle: "default" },
  icons: {
    icon: [{ url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" }],
    apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180" }],
  },
  formatDetection: { telephone: false },
  // Cloudflare 靜態輸出不使用 app/manifest.ts（由 scripts/build-cloudflare.mjs 產生同內容的檔案），需手動連結
  ...(process.env.PFM_TARGET === "cloudflare" ? { manifest: "/manifest.webmanifest" } : {}),
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  interactiveWidget: "resizes-content",
  themeColor: "#f5f6f8",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-Hant-TW" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      </head>
      <body>
        <AppProvider>
          <ToastProvider>
            <AppShell>{children}</AppShell>
            <ServiceWorkerRegister />
          </ToastProvider>
        </AppProvider>
      </body>
    </html>
  );
}
