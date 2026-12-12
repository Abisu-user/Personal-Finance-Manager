import {
  ArrowLeftRight, Briefcase, Building2, Bus, CircleEllipsis, Clock, Coins, CreditCard, Gamepad2, Gift,
  GraduationCap, HeartPulse, Home, Landmark, LineChart, Percent, Plane, Receipt, ShoppingBag, Smartphone,
  TrendingUp, Utensils, Wallet, WalletCards, type LucideIcon,
} from "lucide-react";

const ICONS: Record<string, LucideIcon> = {
  utensils: Utensils, bus: Bus, "gamepad-2": Gamepad2, "shopping-bag": ShoppingBag, home: Home,
  "building-2": Building2, "heart-pulse": HeartPulse, "graduation-cap": GraduationCap, plane: Plane,
  smartphone: Smartphone, receipt: Receipt, "circle-ellipsis": CircleEllipsis, briefcase: Briefcase,
  gift: Gift, clock: Clock, percent: Percent, "trending-up": TrendingUp, coins: Coins,
  wallet: Wallet, landmark: Landmark, "credit-card": CreditCard, "wallet-cards": WalletCards,
  "line-chart": LineChart, transfer: ArrowLeftRight,
};

export const ICON_NAMES = Object.keys(ICONS);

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
