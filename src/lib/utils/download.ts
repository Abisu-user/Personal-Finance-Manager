/** 下載檔案（瀏覽器）。iPhone 會出現「下載」或分享選單，可存到「檔案」App。 */
export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export const textBlob = (text: string, type = "text/csv;charset=utf-8") => new Blob([text], { type });
