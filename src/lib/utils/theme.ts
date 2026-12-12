import type { ThemePreference } from "@/lib/domain/types";

/** 只把主題寫進 localStorage（少量非敏感 UI 設定），讓下次開啟時不閃爍 */
export const THEME_KEY = "pfm-theme";

export function applyTheme(theme: ThemePreference, gain: "red" | "green" = "red") {
  const dark =
    theme === "dark" || (theme === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  const root = document.documentElement;
  root.classList.toggle("dark", dark);
  root.dataset.gain = gain;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? "#0d1218" : "#f5f6f8");
  try {
    localStorage.setItem(THEME_KEY, JSON.stringify({ theme, gain }));
  } catch {
    /* 私密模式等情況可忽略 */
  }
}

/** 放在 <head> 的內嵌腳本，在 React 載入前套用主題 */
export const themeInitScript = `(function(){try{var s=JSON.parse(localStorage.getItem("${THEME_KEY}")||"{}");var t=s.theme||"system";var d=t==="dark"||(t==="system"&&matchMedia("(prefers-color-scheme: dark)").matches);var r=document.documentElement;if(d)r.classList.add("dark");r.dataset.gain=s.gain||"red";}catch(e){}})();`;
