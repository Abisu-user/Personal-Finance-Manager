"use client";

import Link from "next/link";
import { Copy } from "lucide-react";
import { PageHeader } from "@/components/layout/app-shell";
import { useToast } from "@/components/ui/toast";

/** iPhone 捷徑設定教學（動作名稱依 iOS 繁體中文介面） */
export default function ShortcutGuidePage() {
  // 頁面只在用戶端渲染（AppShell ready 後），可直接讀取網址
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const catUrl = `${origin}/api/v1/shortcuts/categories`;
  const txUrl = `${origin}/api/v1/shortcuts/transactions`;
  const quickUrl = `${origin}/add?quick=1`;

  return (
    <div className="pb-6">
      <PageHeader title="捷徑設定教學" />
      <p className="px-1 text-sm leading-relaxed text-muted">
        完成後：敲 iPhone 背面三下 → 輸入金額 → 選分類 → 輸入名稱 → 顯示「已記帳」。大約 5 分鐘可以設定好。
      </p>

      <Step n={0} title="準備">
        <ul className="list-disc space-y-1 pl-5">
          <li>在 App 登入並開啟雲端同步。</li>
          <li>
            到 <Link href="/more/shortcuts" className="font-semibold text-accent">更多 → iPhone 捷徑</Link> 建立 Token，選好預設帳戶（例如現金），複製 Token。
          </li>
          <li>打開 iPhone 內建的「捷徑」App，按右上角「＋」建立新捷徑，命名為「記帳」。</li>
        </ul>
      </Step>

      <Step n={1} title="輸入金額">
        <p>加入動作「要求輸入」：</p>
        <Fields rows={[["類型", "數字"], ["提示", "金額"]]} />
        <p>點這個動作的結果，「重新命名」為 <b>金額</b>。</p>
      </Step>

      <Step n={2} title="Token">
        <p>加入動作「文字」，內容貼上：</p>
        <Code text="Bearer 你的Token" note="把「你的Token」換成剛才複製的 pfm_ 開頭文字，Bearer 後面有一個空格。" />
        <p>把結果重新命名為 <b>授權</b>。</p>
      </Step>

      <Step n={3} title="讀取分類清單">
        <p>加入動作「取得 URL 內容」，網址填：</p>
        <Code text={catUrl} />
        <p>展開動作，設定：</p>
        <Fields rows={[["方法", "GET"], ["標頭", "新增：鍵 Authorization，值選變數「授權」"]]} />
        <p>再加入動作「取得字典值」：取得「names」的值（來源是上一個動作的「URL 的內容」）。</p>
        <p>
          再加入「從列表中選擇」，提示填「分類」。結果重新命名為 <b>分類</b>。
        </p>
        <p className="text-xs text-muted">清單裡支出在前；收入分類前面有「收入：」，選它就會記成收入。</p>
      </Step>

      <Step n={4} title="輸入名稱">
        <p>加入動作「要求輸入」：</p>
        <Fields rows={[["類型", "文字"], ["提示", "名稱（可留空）"], ["預設答案", "變數「分類」"]]} />
        <p>結果重新命名為 <b>名稱</b>。</p>
      </Step>

      <Step n={5} title="防止重複記帳的編號">
        <p>加入動作「格式化日期」：日期選「目前日期」，格式選「自訂」，填：</p>
        <Code text="yyyyMMddHHmmssSSS" />
        <p>再加入「隨機數字」（最小 1000、最大 9999），然後加入「文字」，內容依序放入「格式化的日期」、一個「-」、「隨機數字」。結果重新命名為 <b>編號</b>。</p>
        <p className="text-xs text-muted">同一個編號重送時伺服器不會重複記帳，所以「重試」是安全的。</p>
      </Step>

      <Step n={6} title="送出記帳">
        <p>加入動作「取得 URL 內容」，網址填：</p>
        <Code text={txUrl} />
        <Fields
          rows={[
            ["方法", "POST"],
            ["標頭", "Authorization ＝ 變數「授權」"],
            ["要求本文", "JSON"],
          ]}
        />
        <p>在 JSON 中新增四個欄位：</p>
        <Fields
          rows={[
            ["amount（數字）", "變數「金額」"],
            ["category（文字）", "變數「分類」"],
            ["title（文字）", "變數「名稱」"],
            ["externalId（文字）", "變數「編號」"],
          ]}
        />
        <p>
          結果重新命名為 <b>回應</b>。
        </p>
      </Step>

      <Step n={7} title="顯示結果、失敗時重試">
        <p>加入「取得字典值」：取得「回應」中「message」的值，再加入「顯示通知」顯示它。</p>
        <p>
          再加入「取得字典值」取得「回應」中「ok」的值，接著加入「如果」：條件「不是」<b>true</b>，在「如果」裡面加入「從選單中選擇」，兩個選項：
        </p>
        <ul className="list-disc space-y-1 pl-5">
          <li>
            <b>重試</b>：把第 6～7 步的「取得 URL 內容」與「顯示通知」複製一份放進來（同一個編號，不會重複）。
          </li>
          <li>
            <b>改開 App 記帳</b>：加入「URL 編碼」兩次（分別對「名稱」、「分類」），再加入「打開 URL」：
            <Code text={`${quickUrl}&amount=金額&category=編碼後的分類&title=編碼後的名稱`} note="「金額」等文字換成對應的變數。" />
          </li>
        </ul>
        <p className="text-xs text-muted">回應裡的 message 是中文說明，例如「已記帳：午餐 $120（餐飲，現金）」或錯誤原因。</p>
      </Step>

      <Step n={8} title="敲背面三下啟動">
        <p>iPhone「設定」→「輔助使用」→「觸控」→「背面輕點」→「輕點三下」→ 選「記帳」捷徑。</p>
        <p className="text-xs text-muted">需要 iPhone 8 以上、iOS 14 以上。</p>
      </Step>

      <Step n={9} title="沒有網路時：離線記帳捷徑（選用）">
        <p>捷徑沒辦法直接寫入 App 存在手機裡的資料，所以沒網路時改成「開啟 App 並預先填好」，你確認後按儲存：</p>
        <ul className="list-disc space-y-1 pl-5">
          <li>另外建立捷徑「離線記帳」：「要求輸入」金額（數字）→「要求輸入」名稱（文字）→「URL 編碼」名稱 →「打開 URL」：</li>
        </ul>
        <Code text={`${quickUrl}&amount=金額&title=編碼後的名稱`} />
        <p className="text-xs leading-relaxed text-muted">
          限制：「打開 URL」一定會用 Safari 開啟。如果你平常是從主畫面圖示開 App，Safari 裡的資料和主畫面 App 是分開的；
          只要 Safari 也登入並開啟同步，有網路時兩邊會自動同步。完全沒網路又只用主畫面 App 時，請直接打開 App 記帳。
        </p>
      </Step>

      <Step n={10} title="常見問題">
        <ul className="list-disc space-y-1 pl-5">
          <li>「Token 無效」：Token 貼錯、漏了「Bearer 」，或已經重新產生過。</li>
          <li>「找不到這個分類」：分類在 App 改名後，重新執行捷徑選一次即可。</li>
          <li>「請求太頻繁」：每個 Token 每分鐘最多 30 次，稍等一分鐘。</li>
          <li>記了帳但 App 沒看到：確認 App 已開啟雲端同步，回到 App 會自動同步。</li>
          <li>手機遺失：到「更多 → iPhone 捷徑」撤銷 Token。</li>
        </ul>
      </Step>
    </div>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <section className="mt-3 rounded-2xl bg-surface p-4 text-sm leading-relaxed" aria-label={`第 ${n} 步 ${title}`}>
      <h2 className="mb-2 font-semibold">
        <span className="num mr-2 inline-grid h-6 w-6 place-items-center rounded-full bg-accent-soft text-xs text-accent">{n}</span>
        {title}
      </h2>
      <div className="space-y-2">{children}</div>
    </section>
  );
}

function Fields({ rows }: { rows: Array<[string, string]> }) {
  return (
    <dl className="grid grid-cols-[minmax(0,7.5rem)_1fr] gap-x-2 gap-y-1 rounded-xl bg-surface-2 p-3 text-xs">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-muted">{k}</dt>
          <dd className="min-w-0 break-words">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function Code({ text, note }: { text: string; note?: string }) {
  const toast = useToast();
  return (
    <div>
      <div className="flex items-start gap-2 rounded-xl bg-surface-2 p-3">
        <code className="num min-w-0 flex-1 break-all text-xs">{text}</code>
        <button
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(text);
              toast({ message: "已複製" });
            } catch {
              toast({ message: "無法自動複製，請長按文字複製" });
            }
          }}
          aria-label={`複製 ${text}`}
          className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-surface text-muted"
        >
          <Copy size={14} />
        </button>
      </div>
      {note && <p className="mt-1 text-xs text-muted">{note}</p>}
    </div>
  );
}
