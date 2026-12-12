/**
 * 交易附件（照片）：壓縮後只存在這台裝置的 IndexedDB，不上傳雲端、不同步。
 */
import type { Attachment } from "@/lib/domain/types";
import type { FinanceDB } from "@/lib/db/local-db";
import { uuid } from "@/lib/utils/id";
import { nowISO } from "@/lib/utils/time";

export const MAX_ATTACHMENTS = 5;
const MAX_INPUT_BYTES = 25 * 1024 * 1024;
const MAX_EDGE = 1600;

/** 縮到長邊 1600px 的 JPEG（約 200–500KB）。無法解碼的格式（例如部分 HEIC）會回報錯誤。 */
export async function compressImage(file: File): Promise<Pick<Attachment, "blob" | "mime" | "size" | "width" | "height">> {
  if (!file.type.startsWith("image/")) throw new Error("只支援照片或圖片");
  if (file.size > MAX_INPUT_BYTES) throw new Error("照片太大（上限 25MB）");
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("無法讀取這張照片的格式，請改用 JPG 或 PNG");
  }
  const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
  const width = Math.round(bitmap.width * scale);
  const height = Math.round(bitmap.height * scale);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("瀏覽器無法處理照片");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("照片壓縮失敗"))), "image/jpeg", 0.8),
  );
  return { blob, mime: "image/jpeg", size: blob.size, width, height };
}

export async function addAttachments(db: FinanceDB, transactionId: string, files: File[]): Promise<number> {
  const existing = await db.attachments.where("transactionId").equals(transactionId).count();
  if (existing + files.length > MAX_ATTACHMENTS) throw new Error(`每筆交易最多 ${MAX_ATTACHMENTS} 張照片`);
  // 先全部壓縮（非 Dexie 的非同步工作不能放在資料庫交易內）
  const rows: Attachment[] = [];
  for (const f of files) rows.push({ id: uuid(), transactionId, createdAt: nowISO(), ...(await compressImage(f)) });
  await db.attachments.bulkAdd(rows);
  return rows.length;
}

export async function deleteAttachment(db: FinanceDB, id: string) {
  await db.attachments.delete(id);
}
