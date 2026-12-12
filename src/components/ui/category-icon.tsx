import {
  ArrowLeftRight, Baby, Banknote, Bike, BookOpen, Briefcase, Building2, Bus, Car, Cat, CircleEllipsis, CircleParking,
  Clock, Coffee, Coins, CreditCard, CupSoda, Dog, Droplet, Dumbbell, Film, Flame, Fuel, Gamepad2, Gem, Gift,
  GraduationCap, HandCoins, Heart, HeartPulse, Home, Landmark, LineChart, Moon, Music, Package, Percent, PiggyBank,
  Pill, Pizza, Plane, Receipt, Sandwich, Scissors, Shirt, ShoppingBag, Smartphone, Soup, Sparkles, Stethoscope,
  Ticket, TrainFront, TrendingUp, Tv, Users, Utensils, Wallet, WalletCards, Wifi, Wrench, Zap, type LucideIcon,
} from "lucide-react";

const ICONS: Record<string, LucideIcon> = {
  utensils: Utensils, coffee: Coffee, "cup-soda": CupSoda, sandwich: Sandwich, soup: Soup, pizza: Pizza, moon: Moon,
  bus: Bus, "train-front": TrainFront, car: Car, fuel: Fuel, bike: Bike, "circle-parking": CircleParking, plane: Plane,
  "shopping-bag": ShoppingBag, shirt: Shirt, package: Package, gem: Gem, sparkles: Sparkles, scissors: Scissors,
  home: Home, "building-2": Building2, zap: Zap, droplet: Droplet, flame: Flame, wifi: Wifi, wrench: Wrench,
  smartphone: Smartphone, tv: Tv, "gamepad-2": Gamepad2, film: Film, music: Music, ticket: Ticket, dumbbell: Dumbbell,
  "heart-pulse": HeartPulse, stethoscope: Stethoscope, pill: Pill, "graduation-cap": GraduationCap, "book-open": BookOpen,
  baby: Baby, dog: Dog, cat: Cat, users: Users, heart: Heart, gift: Gift,
  receipt: Receipt, briefcase: Briefcase, clock: Clock, percent: Percent, "trending-up": TrendingUp, coins: Coins,
  banknote: Banknote, "hand-coins": HandCoins, "piggy-bank": PiggyBank,
  wallet: Wallet, landmark: Landmark, "credit-card": CreditCard, "wallet-cards": WalletCards, "line-chart": LineChart,
  "circle-ellipsis": CircleEllipsis, transfer: ArrowLeftRight,
};

/** 可供使用者挑選的圖示（不含系統內部用的 transfer） */
export const ICON_NAMES = Object.keys(ICONS).filter((n) => n !== "transfer");

/** 分類、標籤、帳戶可選的顏色 */
export const COLOR_CHOICES = [
  "#ef4444", "#f97316", "#d97706", "#eab308", "#84cc16", "#16a34a", "#0f7a68", "#14b8a6",
  "#06b6d4", "#0ea5e9", "#2f5bd3", "#6366f1", "#7c3aed", "#a855f7", "#ec4899", "#b4476b",
  "#78716c", "#64748b", "#94a3b8",
];

export function CategoryIcon({
  name,
  color,
  size = 36,
}: {
  name: string;
  color?: string;
  size?: number;
}) {
  const Icon = ICONS[name] ?? CircleEllipsis;
  return (
    <span
      className="inline-flex shrink-0 items-center justify-center rounded-full"
      style={{ width: size, height: size, background: color ? `${color}1f` : "var(--surface-2)", color: color ?? "var(--muted)" }}
      aria-hidden
    >
      <Icon size={Math.round(size * 0.5)} strokeWidth={2} />
    </span>
  );
}
