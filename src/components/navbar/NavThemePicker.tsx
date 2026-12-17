"use client";

import { useTranslations } from "next-intl";
import { useTheme } from "@/contexts/ThemeContext";
import { THEME_OPTIONS } from "@/lib/themes/themeOptions";
import { MenuLabel } from "./experimentalNavPrimitives";

export function NavThemePicker() {
  const t = useTranslations("nav");
  const { theme, setTheme } = useTheme();
  return (
    <div>
      <MenuLabel>{t("settingsMenu.theme")}</MenuLabel>
      <div
        className="grid grid-cols-6 gap-1.5 px-2.5 pb-2 pt-1"
        role="group"
        aria-label={t("settingsMenu.theme")}
      >
        {THEME_OPTIONS.map((option) => {
          const name = t(`settingsMenu.themes.${option.value}`);
          const active = theme === option.value;
          return (
            <button
              key={option.value}
              type="button"
              title={name}
              aria-label={name}
              aria-pressed={active}
              onClick={() => setTheme(option.value)}
              style={{
                background: option.bg,
                borderColor: active ? option.primary : option.border,
              }}
              className="flex h-8 items-center justify-center rounded-md border-2 transition-transform hover:-translate-y-0.5 focus-visible:outline-2 focus-visible:outline-primary"
            >
              <span className="h-2.5 w-2.5 rounded-full" style={{ background: option.primary }} />
            </button>
          );
        })}
      </div>
    </div>
  );
}
