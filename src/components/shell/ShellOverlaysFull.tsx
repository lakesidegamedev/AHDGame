"use client";

import dynamic from "next/dynamic";
import { AdSlot } from "@/components/AdSlot";
import {
  DeferredNominationChoicePrompt,
  DeferredSeasonRecapGate,
  DeferredSingleplayerGuide,
  DeferredStatAllocationGate,
  DeferredTutorialCoachMount,
  DeferredWealthTierRepickGate,
  DeferredSurveyPromptGate,
} from "@/components/DeferredShellOverlays";
import { CharacterSwitchBanner } from "@/components/CharacterSwitchBanner";
import { LiveRefreshBanner } from "@/components/LiveRefreshBanner";
import { SiteFooter } from "@/components/SiteFooter";
import { StatusBar } from "@/components/StatusBar";
import { VpnGateBanner } from "@/components/VpnGateBanner";
import type { ShellFlags } from "./ShellOverlays";

// Lazy-load floating overlays that never contribute to first paint.
const AskDrawer = dynamic(
  () => import("@/components/askDrawer/AskDrawer").then((m) => m.AskDrawer),
  { ssr: false }
);
const BugReportFab = dynamic(
  () => import("@/components/BugReportFab").then((m) => m.BugReportFab),
  { ssr: false }
);

/**
 * Everything the full shell adds over the light one. This module is imported
 * with `import()` only when the shell is not light, so its components and their
 * dependencies stay out of the anonymous landing and sign-in bundles.
 */

/** Sits where the navbar ends, before the banners. */
export function TopLead({ isWikiSubdomain, singleplayer, displayMode }: ShellFlags) {
  return (
    <>
      {!isWikiSubdomain && <BugReportFab displayMode={displayMode} />}
      {/* Experimental opt-in (Settings). Singleplayer has no Ask service. */}
      {!isWikiSubdomain && !singleplayer && <AskDrawer />}
      {!isWikiSubdomain && <VpnGateBanner />}
    </>
  );
}

/** Sits after the banners. */
export function TopGates() {
  return (
    <>
      <DeferredStatAllocationGate />
      <DeferredWealthTierRepickGate />
      <DeferredSeasonRecapGate />
      <DeferredNominationChoicePrompt />
      <DeferredSurveyPromptGate />
    </>
  );
}

/** Sits after `<main>`. */
export function Bottom({
  isWikiSubdomain,
  singleplayer,
  isNativeApp,
  displayMode,
  nativeStatusDock,
  isClientShell,
}: ShellFlags) {
  return (
    <>
      {!isWikiSubdomain && !isNativeApp && <AdSlot />}
      {!isWikiSubdomain && <SiteFooter displayMode={displayMode} />}
      {!isWikiSubdomain && !nativeStatusDock && (
        <StatusBar showOnlineStatus={!isClientShell} turnStatusLink={!singleplayer} />
      )}
      {!isWikiSubdomain && singleplayer && <DeferredSingleplayerGuide />}
      {!isWikiSubdomain && <DeferredTutorialCoachMount />}
      {!isWikiSubdomain && <LiveRefreshBanner />}
      {!isWikiSubdomain && <CharacterSwitchBanner />}
    </>
  );
}
