"use client";

import { CategoryIcon, COLOR_CHOICES, ICON_NAMES } from "@/components/ui/category-icon";

/** 圖示＋顏色選擇（分類、帳戶共用） */
export function AppearancePicker({
  icon,
  color,
  onIcon,
  onColor,
  showIcons = true,
}: {
  icon?: string;
  color: string;
  onIcon?: (v: string) => void;
  onColor: (v: string) => void;
  showIcons?: boolean;
}) {
  return (
    <div className="space-y-3">
      <div>
        <div className="mb-1.5 text-xs text-muted">顏色</div>
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="顏色">
          {COLOR_CHOICES.map((c) => (
            <button
              key={c}
              type="button"
              role="radio"
              aria-checked={color === c}
              aria-label={c}
              onClick={() => onColor(c)}
              className={`h-7 w-7 rounded-full ${color === c ? "ring-2 ring-ink ring-offset-2 ring-offset-surface" : ""}`}
              style={{ background: c }}
            />
          ))}
        </div>
      </div>
      {showIcons && onIcon && (
        <div>
          <div className="mb-1.5 text-xs text-muted">圖示</div>
          <div className="grid grid-cols-8 gap-1.5" role="radiogroup" aria-label="圖示">
            {ICON_NAMES.map((n) => (
              <button
                key={n}
                type="button"
                role="radio"
                aria-checked={icon === n}
                aria-label={n}
                onClick={() => onIcon(n)}
                className={`flex aspect-square items-center justify-center rounded-lg ${icon === n ? "bg-surface-2 ring-2 ring-accent" : ""}`}
              >
                <CategoryIcon name={n} color={icon === n ? color : undefined} size={30} />
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
