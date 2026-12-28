import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import LoginPageClient from "./LoginPageClient";
import { isMissingRequiredEnvError } from "@/lib/config/validatedEnv";
import { getDb } from "@/lib/mongodb";
import type { GameConfig } from "@/lib/db/types/gameConfig";
import { normalizeMaintenanceMode } from "@/lib/maintenanceStatus";
import { isMarginOfVictoryLogin } from "@/lib/auth/lakesideLoginReturn";
import { computeIntakeStatus } from "@/lib/auth/intakeStatus";
import { getEraConfig } from "@/components/landing/eraThemes";
import { getCachedLandingData } from "@/lib/landing/cachedLandingData";
import { getLoginImage } from "@/lib/images/staticCdnAssets";
import { authConfig } from "@/lib/config/auth";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { getCachedWorldFlags } from "@/lib/world/loadWorldFlags";
import { getSiteBrand } from "@/lib/branding";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import type { RegionMode } from "@/lib/world/rp/rpModeManifest";

type LoginPageProps = {
  searchParams: Promise<{ returnTo?: string | string[] }>;
};

function usesMarginOfVictoryBrand(returnTo?: string | string[]): boolean {
  return isMarginOfVictoryLogin(typeof returnTo === "string" ? returnTo : null);
}

export async function generateMetadata({ searchParams }: LoginPageProps): Promise<Metadata> {
  const t = await getTranslations("auth.login");
  const marginOfVictory = usesMarginOfVictoryBrand((await searchParams).returnTo);
  if (marginOfVictory) {
    return { title: { absolute: t("movTitle") }, description: t("movDescription") };
  }
  let siteBrand = getSiteBrand("full");
  try {
    const db = await getDb();
    const worldFlags = await getCachedWorldFlags(db);
    siteBrand = getSiteBrand(worldFlags.regionMode);
  } catch {
    // Keep default brand on transient DB hiccup.
  }
  return { title: `Login | ${siteBrand}`, description: t("metaDescription") };
}

export default async function LoginPage({ searchParams }: LoginPageProps) {
  const marginOfVictory = usesMarginOfVictoryBrand((await searchParams).returnTo);
  let maintenanceMode = false;
  let registrationOpen = true;
  let wireframeColor: string | undefined;
  let eraLabel: string | undefined;
  let eraTagline: string | undefined;
  let loginImageUrl: string | undefined;

  try {
    const db = await getDb();
    const [config, gs] = await Promise.all([
      gameConfigCollection(db).findOne(
        { _id: "default" },
        { projection: { maintenanceMode: 1, registrationEnabled: 1, seedYear: 1 } }
      ),
      gameStateCollection<{ _id: string; regionMode?: RegionMode }>(db).findOne(
        { _id: "current" },
        { projection: { regionMode: 1 } }
      ),
    ]);
    const regionMode: RegionMode = gs?.regionMode === "rp" ? "rp" : "full";

    // The login page only ever needs "is maintenance active at all" — no
    // partial-specific copy here (MaintenancePartialBanner carries the
    // player-facing partial notice).
    maintenanceMode = normalizeMaintenanceMode(config?.maintenanceMode) !== "off";
    registrationOpen = computeIntakeStatus(config).registration.open;
    const eraConfig = getEraConfig(config?.seedYear ?? 1979, regionMode);
    wireframeColor = eraConfig.wireframeColor ?? undefined;
    eraLabel = eraConfig.label;
    eraTagline = eraConfig.loginTagline;
    // The landing page counts up to the current in-game year, so the plain
    // "set in YEAR" tagline names the same year instead of the era's start.
    const landing = await getCachedLandingData().catch(() => null);
    if (landing && landing.currentYear > eraConfig.year && /set in \d{4}\.$/.test(eraTagline)) {
      eraTagline = eraTagline.replace(/\d{4}\.$/, `${landing.currentYear}.`);
    }
    // Pass image only when an era-specific file is on the CDN (wireframe eras render it ghosted behind scanlines)
    // Fallback to Lincoln memorial for unknown/missing seedYear so production worlds seeded before
    // the era system don't get a broken CRT wireframe login.
    loginImageUrl = getLoginImage(eraConfig.year);
  } catch (error) {
    if (!isMissingRequiredEnvError(error)) {
      console.error("Failed to load login page config:", error);
    }
  }

  const brokerSsoEnabled = authConfig.brokerSsoEnabled();
  const brokerSsoOnly = authConfig.brokerSsoOnly();

  return (
    <LoginPageClient
      marginOfVictory={marginOfVictory}
      initialMaintenanceMode={maintenanceMode}
      registrationOpen={brokerSsoOnly ? false : registrationOpen}
      brokerSsoEnabled={brokerSsoEnabled}
      brokerSsoOnly={brokerSsoOnly}
      wireframeColor={wireframeColor}
      eraLabel={eraLabel}
      eraTagline={eraTagline}
      loginImageUrl={loginImageUrl}
    />
  );
}
