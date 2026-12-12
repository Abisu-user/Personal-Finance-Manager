import type { Category, CategoryKind, UserSettings } from "@/lib/domain/types";

interface Seed {
  name: string;
  icon: string;
  color: string;
  systemKey?: string;
}

/** 預設分類（圖示名稱對應 lucide-react） */
export const DEFAULT_EXPENSE_CATEGORIES: Seed[] = [
  { name: "餐飲", icon: "utensils", color: "#f97316" },
  { name: "交通", icon: "bus", color: "#0ea5e9" },
  { name: "娛樂", icon: "gamepad-2", color: "#a855f7" },
  { name: "購物", icon: "shopping-bag", color: "#ec4899" },
  { name: "日常生活", icon: "home", color: "#14b8a6" },
  { name: "住房", icon: "building-2", color: "#6366f1" },
  { name: "醫療", icon: "heart-pulse", color: "#ef4444" },
  { name: "教育", icon: "graduation-cap", color: "#3b82f6" },
  { name: "旅遊", icon: "plane", color: "#06b6d4" },
  { name: "通訊", icon: "smartphone", color: "#64748b" },
  { name: "手續費", icon: "receipt", color: "#78716c", systemKey: "fee" },
  { name: "其他", icon: "circle-ellipsis", color: "#94a3b8", systemKey: "expense_other" },
];

export const DEFAULT_INCOME_CATEGORIES: Seed[] = [
  { name: "薪資", icon: "briefcase", color: "#16a34a" },
  { name: "獎金", icon: "gift", color: "#eab308" },
  { name: "兼職", icon: "clock", color: "#22c55e" },
  { name: "利息", icon: "percent", color: "#0d9488", systemKey: "interest" },
  { name: "投資收入", icon: "trending-up", color: "#2563eb", systemKey: "investment_income" },
  { name: "股息", icon: "coins", color: "#7c3aed", systemKey: "dividend" },
  { name: "其他", icon: "circle-ellipsis", color: "#94a3b8", systemKey: "income_other" },
];

export function buildDefaultCategories(
  make: (kind: CategoryKind, seed: Seed, order: number) => Category,
): Category[] {
  return [
    ...DEFAULT_EXPENSE_CATEGORIES.map((s, i) => make("expense", s, i)),
    ...DEFAULT_INCOME_CATEGORIES.map((s, i) => make("income", s, i)),
  ];
}

export function defaultSettings(now: string): UserSettings {
  return {
    id: "settings",
    baseCurrency: "TWD",
    timezone: "Asia/Taipei",
    theme: "system",
    gainColor: "red",
    defaultAccountId: null,
    defaultExpenseCategoryId: null,
    defaultIncomeCategoryId: null,
    lastUsedAccountId: null,
    lastUsedCategoryId: {},
    weekStartsOn: 1,
    monthStartDay: 1,
    cloudSyncEnabled: false,
    updatedAt: now,
  };
}
