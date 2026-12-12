"use client";

import { useEffect, useState } from "react";

/**
 * 註冊 Service Worker 並偵測新版本。
 * 新版本不會強制重新整理（避免中斷正在編輯的交易），由使用者自行點選。
 * Service Worker 只管理網站檔案快取，不會碰 IndexedDB 財務資料。
 */
export function ServiceWorkerRegister() {
  const [waiting, setWaiting] = useState<ServiceWorker | null>(null);
  const [updated, setUpdated] = useState(false);

  useEffect(() => {
    if (!("serviceWorker" in navigator) || process.env.NODE_ENV !== "production") return;
    if (sessionStorage.getItem("pfm-just-updated")) {
      sessionStorage.removeItem("pfm-just-updated");
      setTimeout(() => setUpdated(true), 0);
      setTimeout(() => setUpdated(false), 3500);
    }
    let reg: ServiceWorkerRegistration | undefined;
    const track = (r: ServiceWorkerRegistration) => {
      if (r.waiting && navigator.serviceWorker.controller) setWaiting(r.waiting);
      r.addEventListener("updatefound", () => {
        const w = r.installing;
        w?.addEventListener("statechange", () => {
          if (w.state === "installed" && navigator.serviceWorker.controller) setWaiting(w);
        });
      });
    };
    navigator.serviceWorker
      .register("/sw.js", { scope: "/", updateViaCache: "none" })
      .then((r) => {
        reg = r;
        track(r);
      })
      .catch(() => {});
    const onVisible = () => document.visibilityState === "visible" && reg?.update().catch(() => {});
    document.addEventListener("visibilitychange", onVisible);
    let reloading = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (reloading) return;
      reloading = true;
      sessionStorage.setItem("pfm-just-updated", "1");
      window.location.reload();
    });
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);

  if (updated)
    return <Banner>已更新至最新版本。</Banner>;
  if (!waiting) return null;
  return (
    <Banner>
      發現新版本，重新整理即可更新。
      <button
        className="ml-3 font-semibold underline underline-offset-2"
        onClick={() => waiting.postMessage({ type: "SKIP_WAITING" })}
      >
        重新整理
      </button>
    </Banner>
  );
}

function Banner({ children }: { children: React.ReactNode }) {
  return (
    <div className="pt-safe fixed inset-x-0 top-0 z-[70] flex justify-center px-4">
      <div className="animate-fade mt-2 rounded-xl bg-ink px-4 py-2.5 text-sm text-bg shadow-lg">{children}</div>
    </div>
  );
}
