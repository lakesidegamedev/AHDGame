"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { usePathname } from "next/navigation";
import { useLocalStorageValue } from "@/hooks/useLocalStorageValue";
import { isLightweightLayoutPath } from "@/lib/constants/layoutPaths";
import { logError } from "@/lib/utils/errorLog";
import { useAuthMe } from "@/contexts/AuthDataContext";

const STORAGE_KEY = "ahd-theme";

export type Theme =
  | "light"
  | "default"
  | "oled"
  | "usa"
  | "pastel"
  | "dark-pastel"
  | "retro"
  | "solarized"
  | "cloakroom"
  | "broadsheet"
  | "coldwar"
  | "command-1953";

const VALID_THEMES: Theme[] = [
  "light",
  "default",
  "oled",
  "usa",
  "pastel",
  "dark-pastel",
  "retro",
  "solarized",
  "cloakroom",
  "broadsheet",
  "coldwar",
  "command-1953",
];

const EXCLUDED_PATHS = ["/", "/login", "/register", "/banned"];

function isTheme(value: unknown): value is Theme {
  return typeof value === "string" && VALID_THEMES.some((theme) => theme === value);
}

function applyTheme(theme: Theme) {
  if (typeof document === "undefined") return;
  document.documentElement.setAttribute("data-theme", theme);
}

interface ThemeContextValue {
  theme: Theme;
  setTheme: (theme: Theme) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { user: authUser, loading: authLoading } = useAuthMe();
  const stored = useLocalStorageValue(STORAGE_KEY);
  const [accountTheme, setAccountTheme] = useState<Theme | null | undefined>(undefined);
  const [chosenTheme, setChosenTheme] = useState<Theme | null>(null);
  const excludedPath = EXCLUDED_PATHS.includes(pathname ?? "");
  const useStoredThemeOnly = excludedPath || isLightweightLayoutPath(pathname);

  // The account preference takes over once the shared auth bootstrap resolves.
  if (stored !== undefined && !useStoredThemeOnly && !authLoading && accountTheme === undefined) {
    const saved = authUser?.theme;
    setAccountTheme(isTheme(saved) ? saved : null);
    setChosenTheme(null);
  }

  const storedTheme = isTheme(stored) ? stored : "default";
  const theme = chosenTheme ?? (useStoredThemeOnly ? storedTheme : (accountTheme ?? storedTheme));
  const initialized = stored !== undefined && (useStoredThemeOnly || accountTheme !== undefined);

  useEffect(() => {
    if (accountTheme) {
      localStorage.setItem(STORAGE_KEY, accountTheme);
      window.dispatchEvent(
        new StorageEvent("storage", { key: STORAGE_KEY, newValue: accountTheme })
      );
    }
  }, [accountTheme]);

  useEffect(() => {
    if (initialized) applyTheme(excludedPath ? "default" : theme);
  }, [excludedPath, theme, initialized]);

  const setTheme = useCallback((next: Theme) => {
    setChosenTheme(next);
    if (typeof window !== "undefined") {
      localStorage.setItem(STORAGE_KEY, next);
      window.dispatchEvent(new StorageEvent("storage", { key: STORAGE_KEY, newValue: next }));
      applyTheme(next);
      // Persist to user model when logged in
      fetch("/api/settings/theme", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ theme: next }),
      }).catch((error) => {
        logError(error, {
          component: "ThemeContext",
          action: "persist theme to server",
        });
      });
    }
  }, []);

  const value = useMemo(() => ({ theme, setTheme }), [theme, setTheme]);

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    return {
      theme: "default" as Theme,
      setTheme: () => {},
    };
  }
  return ctx;
}
