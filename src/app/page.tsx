import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { getAuthUser } from "@/lib/auth";
import { authConfig } from "@/lib/config/auth";
import { publicPageMetadata } from "@/lib/siteMetadata";
import { getCachedLandingData } from "@/lib/landing/cachedLandingData";
import { ANNOUNCED_2027_LAUNCH, resolveLaunchSchedule } from "@/lib/landing/rules/launchSchedule";
import { toEraId } from "@/lib/marketing/marketedWorld";
import { backgroundMacroFeatureIdsForPreset } from "@/lib/world/worldEntityMap";
import { loadActiveWarCountryIds } from "@/lib/world/activeWarCountries";
import { getMarketedWorldSafe } from "@/lib/marketing/marketedWorldServer";
import { buildGovernmentTypeMap } from "@/lib/landing/governmentTypeMap";
import { fetchDiscordInviteStats } from "@/lib/discord/inviteStats";
import type { DiscordInviteStats } from "@/lib/discord/inviteStats";
import { SandboxHome } from "./_landing-v2/SandboxHome";
import { isSingleplayer } from "@/lib/singleplayer";
import { getDb } from "@/lib/mongodb";
import { singleplayerStatus } from "@/lib/singleplayerServer";

// Auth redirect must stay per-request. Mongo marketing data is served from a
// short in-process TTL cache (see getCachedLandingData) so anonymous stampedes
// do not each pay 5+ fresh DB round-trips.
export const dynamic = "force-dynamic";
export async function generateMetadata(): Promise<Metadata> {
  const [t, locale, world] = await Promise.all([
    getTranslations("auth"),
    getLocale(),
    getMarketedWorldSafe(),
  ]);
  const countries = new Intl.ListFormat(locale).format(world.playable.map(({ name }) => name));
  return publicPageMetadata({
    title: t("landing.metaTitle"),
    description: t("landing.metaDescription", { countries }),
    pathname: "/",
  });
}

export default async function LandingPage() {
  if (isSingleplayer()) {
    const status = await singleplayerStatus(await getDb());
    if (!status.hasWorld) redirect("/singleplayer");
    if (status.mode === "worldsim") redirect("/singleplayer/worldsim");
    if (!status.hasCharacter) redirect("/create-character");
    redirect("/profile");
  }

  const user = await getAuthUser();
  if (user) {
    redirect("/profile");
  }

  // Discord invite stats already have a 5-minute in-process TTL; fetch in
  // parallel with the cached Mongo snapshot so the community section paints
  // without a post-hydration waterfall. Failures are isolated so a DB outage
  // does not block Discord counts (and vice versa).
  const [snapshot, discordStats, world, activeWarCountryIds] = await Promise.all([
    getCachedLandingData().catch(() => null),
    fetchDiscordInviteStats().catch(() => null as DiscordInviteStats | null),
    getMarketedWorldSafe(),
    getDb()
      .then((db) => loadActiveWarCountryIds(db))
      .catch(() => [] as string[]),
  ]);

  const seedYear = snapshot?.seedYear ?? 1979;
  const currentYear = snapshot?.currentYear ?? seedYear;
  const regionMode = snapshot?.regionMode ?? "full";
  const playerCounts = snapshot?.playerCounts ?? {};
  const governmentTypes = snapshot?.governmentTypes ?? buildGovernmentTypeMap();
  // The landing's tier rosters key on the era's default preset; so does this.
  const backgroundMacroFeatureIds = backgroundMacroFeatureIdsForPreset(
    `${toEraId(seedYear)}-default`,
    regionMode
  );
  // The announced dates only stand in for a full 2027 world; Realpolitik Mode
  // and any other world show a clock only once staff set times in config.
  const launch = snapshot
    ? resolveLaunchSchedule(
        snapshot.launch,
        new Date().getTime(),
        toEraId(seedYear) === "2027" && regionMode !== "rp" ? ANNOUNCED_2027_LAUNCH : null
      )
    : null;

  return (
    <SandboxHome
      isSignedIn={false}
      era={seedYear}
      regionMode={regionMode}
      brokerSsoOnly={authConfig.brokerSsoOnly()}
      playerCounts={playerCounts}
      governmentTypes={governmentTypes}
      discordStats={discordStats}
      world={world}
      backgroundMacroFeatureIds={backgroundMacroFeatureIds}
      activeWarCountryIds={activeWarCountryIds}
      currentYear={currentYear}
      launch={launch}
      renderedAt={new Date().toISOString()}
    />
  );
}
