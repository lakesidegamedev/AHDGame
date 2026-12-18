"use client";

import Image from "next/image";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { apiErrorText } from "@/lib/errors/catalog";
import {
  PATREON_BORDER_OPTIONS,
  PATREON_HIGHLIGHT_COLORS,
  getBorderRequiredTier,
} from "@/lib/db/types/patreon";
import type { PatreonBorderOption, PatreonTier, ProfileBorderKey } from "@/lib/db/types/patreon";
import { useHolidaySeason } from "@/lib/ui/holidaySeason";
import { ProfileBorder } from "@/components/patreon/ProfileBorder";
import { bypassNextImageOptimization } from "@/lib/images/bypassImageOptimization";
import { isStoreAppDocument } from "@/lib/displayMode";

interface ProfileBorderState {
  patreonTier: PatreonTier;
  patreonHighlightColor: string | null;
  patreonProfileBorder: ProfileBorderKey | null;
  isPatronActive: boolean;
  isAdmin: boolean;
}

// The store-app marker is set once by the root layout and never changes.
const subscribeNever = () => () => {};

type AccessLevel = "signed-out" | "guest" | "supporter" | "supporter-plus" | "supporter-plus-plus";

function getAccessLevel(state: ProfileBorderState | null | undefined): AccessLevel {
  if (state === undefined) return "signed-out";
  if (state?.isAdmin) return "supporter-plus-plus";
  if (!state?.isPatronActive || state.patreonTier === null) return "guest";
  if (state.patreonTier === "supporter-plus-plus") return "supporter-plus-plus";
  if (state.patreonTier === "supporter-plus") return "supporter-plus";
  return "supporter";
}

function isBorderUnlocked(option: PatreonBorderOption, accessLevel: AccessLevel) {
  if (accessLevel === "signed-out") return false;
  const required = getBorderRequiredTier(option);
  if (required === "free") return true;
  if (accessLevel === "supporter-plus-plus") return true;
  if (accessLevel === "supporter-plus") return required !== "supporter-plus-plus";
  if (accessLevel === "supporter") return required === "supporter";
  return false;
}

function borderSubtitle(option: PatreonBorderOption): string {
  if (option.seasonal === "winter") {
    const required = getBorderRequiredTier(option);
    if (required === "free") return "Free for everyone during the winter holidays.";
    if (required === "supporter") return "Supporter winter holiday border.";
    if (required === "supporter-plus") return "Supporter+ animated/frame holiday border.";
    return "Champion exclusive winter holiday border.";
  }
  return option.tintable ? "Uses your selected tint color." : "Fixed theme style.";
}

function borderLockLabel(option: PatreonBorderOption, accessLevel: AccessLevel): string {
  const required = getBorderRequiredTier(option);
  if (accessLevel === "signed-out") return "Sign in to equip";
  if (required === "supporter-plus-plus") return "Champion only";
  if (required === "supporter-plus") {
    if (accessLevel === "supporter") return "Supporter+ only";
    if (option.group === "animated") return "Supporter+ animated";
    if (option.group === "frame") return "Supporter+ frames";
    return "Supporter+ only";
  }
  return "Supporter unlock";
}

/**
 * Portrait border chooser for the profile media card in Settings, beside the
 * profile picture upload. Saves through the same /api/settings/patreon route
 * the supporter section uses; picking the active border again removes it.
 */
export function ProfileBorderPicker({
  previewUrl,
  previewName,
}: {
  previewUrl?: string | null;
  previewName?: string;
}) {
  const [state, setState] = useState<ProfileBorderState | null | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  // Supporter cosmetics are bought outside the App Store, so the phone app
  // hides this picker (guideline 3.1.1), as it hides the supporter section.
  const storeApp = useSyncExternalStore(subscribeNever, isStoreAppDocument, () => false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");

  useEffect(() => {
    let cancelled = false;
    fetch("/api/auth/me")
      .then(async (res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled) return;
        if (!data?.user) {
          setState(undefined);
          return;
        }
        setState({
          patreonTier: data.user.patreonTier ?? null,
          patreonHighlightColor: data.user.patreonHighlightColor ?? null,
          patreonProfileBorder: data.user.patreonProfileBorder ?? null,
          isPatronActive: Boolean(data.user.isPatronActive),
          isAdmin: Boolean(data.user.isAdmin),
        });
      })
      .catch(() => {
        if (!cancelled) setState(null);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const accessLevel = getAccessLevel(state);
  const tintColor = state?.patreonHighlightColor ?? PATREON_HIGHLIGHT_COLORS.default;
  const isHolidaySeason = useHolidaySeason();
  const showSeasonalBorders = isHolidaySeason || Boolean(state?.isAdmin);

  const groups = useMemo(
    () => [
      ...(showSeasonalBorders
        ? [{ id: "seasonal", label: "Winter Holiday (Dec 1 to Jan 6)" }]
        : []),
      { id: "default", label: "Default" },
      { id: "static", label: "Tinted static" },
      { id: "animated", label: "Animated" },
      { id: "frame", label: "Frames" },
    ],
    [showSeasonalBorders]
  );

  async function save(borderKey: ProfileBorderKey | null) {
    if (!state) return;
    const previous = state;
    setState({ ...state, patreonProfileBorder: borderKey });
    setSaving(true);
    setError("");
    setSaved("");
    try {
      const res = await fetch("/api/settings/patreon", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ patreonProfileBorder: borderKey }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setError(apiErrorText(data, "Failed to save profile border"));
        setState(previous);
        return;
      }
      setSaved(borderKey ? "Profile border saved." : "Profile border removed.");
    } catch {
      setError("Failed to save profile border");
      setState(previous);
    } finally {
      setSaving(false);
    }
  }

  if (storeApp) return null;

  const previewInitial = (previewName?.trim().charAt(0) || "A").toUpperCase();

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <p className="text-body font-semibold text-foreground">Profile border</p>
          <p className="mt-0.5 text-body-sm text-muted">
            Everyone gets free seasonal holiday borders during the winter window. Supporter unlocks
            default, tinted static, and festive borders; Supporter+ unlocks animated and frame
            borders; Champion unlocks exclusive seasonal styles. Pick the active border again to
            remove it.
          </p>
        </div>
        {(accessLevel === "guest" || accessLevel === "signed-out") && (
          <a
            href="#settings-account"
            className="shrink-0 text-body-sm font-medium text-primary underline-offset-4 hover:underline"
          >
            Supporter settings
          </a>
        )}
      </div>

      {groups.map((group) => {
        const options = PATREON_BORDER_OPTIONS.filter((option) => option.group === group.id);
        if (options.length === 0) return null;

        return (
          <div key={group.id} className="space-y-3">
            <p className="text-body-sm font-medium text-muted">{group.label}</p>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {options.map((option) => {
                const selected = state?.patreonProfileBorder === option.key;
                const unlocked = isBorderUnlocked(option, accessLevel);
                const showLock = !unlocked;

                return (
                  <div key={option.key} className="relative overflow-hidden rounded-2xl">
                    <button
                      type="button"
                      disabled={!unlocked}
                      aria-pressed={selected}
                      onClick={() => void save(selected ? null : option.key)}
                      className={`w-full rounded-2xl border p-4 text-left transition ${
                        selected
                          ? "border-primary/50 bg-primary/10 shadow-sm"
                          : "border-card-border/80 bg-background/50 hover:border-primary/30"
                      } ${showLock ? "opacity-65" : ""} ${!unlocked ? "cursor-default" : ""}`}
                    >
                      <div className="mb-3 flex items-center justify-center rounded-2xl bg-background/45 py-4">
                        <ProfileBorder borderKey={option.key} tintColor={tintColor}>
                          {previewUrl ? (
                            <div className="relative h-16 w-16 overflow-hidden rounded-[1.1rem] bg-card">
                              <Image
                                src={previewUrl}
                                alt=""
                                fill
                                sizes="64px"
                                className="object-cover"
                                unoptimized={bypassNextImageOptimization(previewUrl)}
                              />
                            </div>
                          ) : (
                            <div className="flex h-16 w-16 items-center justify-center rounded-[1.1rem] bg-card text-heading font-bold text-foreground">
                              {previewInitial}
                            </div>
                          )}
                        </ProfileBorder>
                      </div>
                      <p className="text-body font-medium text-foreground">{option.label}</p>
                      <p className="mt-1 text-body-sm leading-relaxed text-muted">
                        {borderSubtitle(option)}
                      </p>
                    </button>

                    {showLock && (
                      <div className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-2xl bg-background/38 backdrop-blur-[2px]">
                        <div className="rounded-full border border-white/10 bg-background/70 px-3 py-1 text-body-sm font-medium text-foreground shadow">
                          {borderLockLabel(option, accessLevel)}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}

      {(error || saved) && (
        <p className={`text-body ${error ? "text-error" : "text-success"}`}>
          {error || saved}
          {saving ? " Saving..." : ""}
        </p>
      )}
    </div>
  );
}
