/** 時間工具：預設時區 Asia/Taipei */
export const DEFAULT_TZ = "Asia/Taipei";

function parts(date: Date, timeZone: string) {
  const f = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const o: Record<string, string> = {};
  for (const p of f.formatToParts(date)) o[p.type] = p.value;
  return o;
}

/** 指定時區的當地日期 YYYY-MM-DD */
export function localDate(date = new Date(), timeZone = DEFAULT_TZ): string {
  const p = parts(date, timeZone);
  return `${p.year}-${p.month}-${p.day}`;
}

/** 指定時區的當地時間 HH:mm */
export function localTime(date = new Date(), timeZone = DEFAULT_TZ): string {
  const p = parts(date, timeZone);
  return `${p.hour}:${p.minute}`;
}

/** 由當地日期與時間（台北 +08:00）組出 ISO 字串 */
export function toOccurredAt(date: string, time: string): string {
  return `${date}T${time.length === 5 ? `${time}:00` : time}+08:00`;
}

export function nowISO(): string {
  return new Date().toISOString();
}

export function monthRange(ref: string): { from: string; to: string } {
  const [y, m] = ref.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const mm = String(m).padStart(2, "0");
  return { from: `${y}-${mm}-01`, to: `${y}-${mm}-${String(last).padStart(2, "0")}` };
}

export function shiftMonth(ref: string, delta: number): string {
  const [y, m] = ref.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-01`;
}

const WEEKDAY = ["日", "一", "二", "三", "四", "五", "六"];
export function formatDateLabel(date: string, today = localDate()): string {
  if (date === today) return "今天";
  const [y, m, d] = date.split("-").map(Number);
  const wd = WEEKDAY[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return `${m}月${d}日（${wd}）`;
}

/**
 * 任何 ISO 時間 → 台北時間 "YYYY-MM-DDTHH:mm:ss+08:00"。
 * 雲端 timestamptz 會以 UTC 回傳，轉回與本機相同的格式，確保字串排序與顯示一致。
 */
export function toTaipeiISO(value: string | Date): string {
  const d = typeof value === "string" ? new Date(value) : value;
  const p = parts(d, DEFAULT_TZ);
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}+08:00`;
}
