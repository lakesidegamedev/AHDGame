"use client";

/**
 * Gear dropdown for the grouped-cards desktop navigation: settings, editing the
 * navigation, hiding Ask Andy, a quick theme picker and sign out.
 */

import React, { useState, type RefObject } from "react";
import { useTranslations } from "next-intl";
import { useOptionalAuthMe, useRefetchNav } from "@/contexts/AuthDataContext";
import { useToast } from "@/contexts/ToastContext";
import { DropdownPanel, MenuRow } from "./experimentalNavPrimitives";
import { NavThemePicker } from "./NavThemePicker";
import { PixelNavIcon } from "./PixelNavIcon";

interface Props {
  anchorRef: RefObject<HTMLElement | null>;
  panelRef: RefObject<HTMLDivElement | null>;
  singleplayer: boolean;
  closeAll: () => void;
  onEditNavigation: () => void;
  onSignOut: () => void;
}

const rowClass =
  "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-body-sm text-fg-2 transition-colors hover:bg-white/5 hover:text-foreground disabled:cursor-wait disabled:opacity-50";

export function NavSettingsMenu({
  anchorRef,
  panelRef,
  singleplayer,
  closeAll,
  onEditNavigation,
  onSignOut,
}: Props) {
  const t = useTranslations("nav");
  const auth = useOptionalAuthMe();
  const refetchNav = useRefetchNav();
  const { showToast } = useToast();
  const [andyHidden, setAndyHidden] = useState(auth?.user?.askDrawerHidden === true);
  const [savingAndy, setSavingAndy] = useState(false);

  const toggleAndy = async () => {
    const next = !andyHidden;
    setAndyHidden(next);
    setSavingAndy(true);
    try {
      const response = await fetch("/api/settings/experimental-features", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ askDrawerHidden: next }),
      });
      if (!response.ok) throw new Error(String(response.status));
      refetchNav();
    } catch {
      setAndyHidden(!next);
      showToast(t("settingsMenu.saveError"), "error");
    } finally {
      setSavingAndy(false);
    }
  };

  return (
    <DropdownPanel anchorRef={anchorRef} panelRef={panelRef} align="right" width="w-72">
      <MenuRow href="/settings" onNavigate={closeAll}>
        {t("common.settings")}
      </MenuRow>
      <button
        type="button"
        className={rowClass}
        onClick={() => {
          closeAll();
          onEditNavigation();
        }}
      >
        {t("settingsMenu.editNavigation")}
      </button>
      {!singleplayer && (
        <button
          type="button"
          role="switch"
          aria-checked={!andyHidden}
          disabled={savingAndy}
          className={rowClass}
          onClick={() => void toggleAndy()}
        >
          <span>{t("settingsMenu.askAndy")}</span>
          <span
            aria-hidden="true"
            className={`ml-auto flex h-4 w-7 items-center rounded-full p-0.5 transition-colors ${andyHidden ? "bg-card-border" : "bg-primary"}`}
          >
            <span
              className={`h-3 w-3 rounded-full bg-white transition-transform ${andyHidden ? "" : "translate-x-3"}`}
            />
          </span>
        </button>
      )}

      <div className="my-1 h-px bg-card-border" />
      <NavThemePicker />

      {!singleplayer && (
        <>
          <div className="my-1 h-px bg-card-border" />
          <button
            type="button"
            className={`${rowClass} !text-error`}
            onClick={() => {
              closeAll();
              onSignOut();
            }}
          >
            {t("common.signOut")}
          </button>
        </>
      )}
    </DropdownPanel>
  );
}

export function NavSettingsIcon() {
  return <PixelNavIcon name="gear" className="h-[17px] w-[17px]" />;
}
