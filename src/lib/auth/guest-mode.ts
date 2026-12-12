"use client";

import { useSyncExternalStore } from "react";

/**
 * 「不登入，只在這台裝置使用」的選擇。只是一個 UI 偏好（不含財務資料），存在 localStorage。
 * 登入成功或登出時清除，下次未登入時會再次顯示登入畫面。
 */
const KEY = "pfm-guest-mode";
const EVENT = "pfm-guest-mode-change";

export function setGuestMode(on: boolean) {
  try {
    if (on) localStorage.setItem(KEY, "1");
    else localStorage.removeItem(KEY);
  } catch {
    /* 隱私模式等無法寫入時忽略 */
  }
  window.dispatchEvent(new Event(EVENT));
}

function read(): boolean {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

function subscribe(cb: () => void) {
  window.addEventListener(EVENT, cb);
  window.addEventListener("storage", cb);
  return () => {
    window.removeEventListener(EVENT, cb);
    window.removeEventListener("storage", cb);
  };
}

export function useGuestMode(): boolean {
  return useSyncExternalStore(subscribe, read, () => false);
}
