export const metadata = { title: "離線" };

export default function OfflinePage() {
  return (
    <div className="flex min-h-[60dvh] flex-col justify-center text-sm">
      <h1 className="text-lg font-semibold">目前沒有網路</h1>
      <p className="mt-2 text-muted">這個頁面尚未存到裝置上。已存在本機的記帳資料不受影響，恢復網路後再試一次。</p>
    </div>
  );
}
