import Link from "next/link";
import type { ComponentProps } from "react";
import type { Db, ObjectId } from "mongodb";
import type { Character } from "@/lib/db/types/character";
import type { GameConfig } from "@/lib/db/types/gameConfig";
import type { GameState } from "@/lib/db/types/gameState";
import { CURRENCY_SYMBOLS, getCountryIdForCurrency } from "@/lib/constants/currencies";
import { resolveCampaignPriceLevel } from "@/lib/campaigns/rules/priceLevel";
import { getHomeCurrency } from "@/lib/currency/characterFunds";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { loadFirstDays } from "@/lib/onboarding/firstDays";
import { isOnboardingDismissed, loadOnboardingChecklist } from "@/lib/onboarding/checklist";
import { isWithinOnboardingWindow } from "@/lib/onboarding/stepStamps";
import { onboardingRewardAmount } from "@/lib/onboarding/reward";
import { onboardingRewardLocalAmount } from "@/lib/onboarding/rules";
import {
  buildPartyTenures,
  fetchPartyHistory,
  fetchPartyNameChanges,
  type PartyTenure,
} from "@/lib/parties/historyQuery";
import { countImplementedSuggestions } from "@/lib/suggestions/completionAnnouncement";
import { partiesUrl } from "@/lib/urls";
import type { gameDateAnchorFromState } from "@/lib/utils/gameDate";
import { CareerHistory } from "./CareerHistory";
import { FirstDaysPanel } from "./FirstDaysPanel";
import { OnboardingFlaggedCard } from "./OnboardingFlaggedCard";
import { ProfileSocial } from "./ProfileSocial";
import { PROFILE_LINK_CLASS } from "./profileStyles";

export async function FirstDaysSection({
  db,
  character,
  firstStepsRequested,
  gameYear,
  campaignCost,
  linkLabel,
}: {
  db: Db;
  character: Character;
  firstStepsRequested: boolean;
  gameYear: number | null;
  campaignCost: ComponentProps<typeof FirstDaysPanel>["campaignCost"];
  linkLabel: string;
}) {
  const firstDays = await loadFirstDays(
    db,
    character,
    new Date(),
    firstStepsRequested ? "requested" : "automatic"
  ).catch(() => null);

  if (firstDays) {
    return (
      <FirstDaysPanel
        key={character._id.toString()}
        data={firstDays}
        year={gameYear}
        campaignCost={campaignCost}
        partiesHref={partiesUrl(character.countryId)}
      />
    );
  }
  return (
    <Link href="/profile?firstSteps=1#first-steps" className={PROFILE_LINK_CLASS}>
      {linkLabel}
    </Link>
  );
}

export async function OnboardingChecklistSection({
  db,
  character,
  forexEnabled,
  gameConfig,
  preset,
}: {
  db: Db;
  character: Character;
  forexEnabled: boolean;
  gameConfig: GameConfig | null;
  preset: GameState["preset"];
}) {
  if (!isWithinOnboardingWindow(character)) {
    return <OnboardingFlaggedCard checklist={null} bannerDismissed={true} />;
  }
  if (isOnboardingDismissed(character) || character.onboarding?.rewardGrantedAt !== undefined) {
    return (
      <OnboardingFlaggedCard checklist={null} bannerDismissed={!!character.onboardingDismissed} />
    );
  }
  const checklist = await loadOnboardingChecklist(db, character);
  const homeCurrency = getHomeCurrency(character, preset);
  const anchorCountry = getCountryIdForCurrency(homeCurrency);
  const rateDoc = forexEnabled
    ? await exchangeRatesCollection(db).findOne({ _id: anchorCountry })
    : null;
  return (
    <OnboardingFlaggedCard
      checklist={{
        steps: checklist.steps,
        completedCount: checklist.completedCount,
        total: checklist.total,
        rewardAmount: onboardingRewardLocalAmount(
          Math.round(
            onboardingRewardAmount(gameConfig?.startingFunds) *
              resolveCampaignPriceLevel(gameConfig?.campaignEraPriceLevelEnabled, preset)
          ),
          forexEnabled,
          homeCurrency,
          rateDoc?.rate,
          preset
        ),
        rewardSymbol: forexEnabled ? CURRENCY_SYMBOLS[homeCurrency] : "₳",
      }}
      bannerDismissed={!!character.onboardingDismissed}
    />
  );
}

export async function ProfileSocialSection({
  db,
  userId,
  discordId,
  discordUsername,
  discordAvatar,
  lastActivity,
}: {
  db: Db;
  userId: ObjectId | null;
  discordId: string | null;
  discordUsername: string | null;
  discordAvatar: string | null;
  lastActivity: Date | null;
}) {
  const implementedSuggestions = await countImplementedSuggestions(db, { userId });
  return (
    <ProfileSocial
      discordId={discordId}
      discordUsername={discordUsername}
      discordAvatar={discordAvatar}
      lastActivity={lastActivity}
      implementedSuggestions={implementedSuggestions}
    />
  );
}

export async function CareerHistorySection({
  db,
  characterId,
  currentPartyId,
  currentPartyCountryId,
  currentPartyName,
  partyJoinedAt,
  careerHistory,
  currentOffice,
  countryId,
  currentOfficeLabel,
  gameDateAnchor,
}: {
  db: Db;
  characterId: ObjectId;
  currentPartyId: string;
  currentPartyCountryId: Character["countryId"];
  currentPartyName: string | null;
  partyJoinedAt: Date | null;
  careerHistory: ComponentProps<typeof CareerHistory>["character"]["careerHistory"];
  currentOffice: Character["currentOffice"];
  countryId: Character["countryId"];
  currentOfficeLabel: string | null;
  gameDateAnchor: ReturnType<typeof gameDateAnchorFromState> | undefined;
}) {
  const careerPartyIds = [
    ...new Set((careerHistory ?? []).map((e) => e.party).filter((p): p is string => !!p)),
  ];
  const numericIds = careerPartyIds.map(Number).filter((n) => !Number.isNaN(n));
  const [partyHistoryEvents, careerParties] = await Promise.all([
    fetchPartyHistory(db, characterId),
    numericIds.length > 0
      ? politicalPartiesCollection(db)
          .find({ sequentialId: { $in: numericIds } })
          .project({ sequentialId: 1, name: 1, countryId: 1 })
          .toArray()
      : Promise.resolve([]),
  ]);
  const partyNameChanges = await fetchPartyNameChanges(db, partyHistoryEvents);

  const partyNames: Record<string, string> = {};
  for (const p of careerParties) {
    partyNames[`${p.countryId}:${p.sequentialId}`] = p.name;
  }
  for (const ev of partyHistoryEvents) {
    if (ev.oldPartyId && ev.oldPartyCountryId && ev.oldPartyName) {
      partyNames[`${ev.oldPartyCountryId}:${ev.oldPartyId}`] = ev.oldPartyName;
    }
    if (ev.newPartyId && ev.newPartyCountryId && ev.newPartyName) {
      partyNames[`${ev.newPartyCountryId}:${ev.newPartyId}`] = ev.newPartyName;
    }
  }
  const partyHistory: PartyTenure[] = buildPartyTenures(
    partyHistoryEvents,
    {
      partyId: currentPartyId,
      partyCountryId: currentPartyCountryId,
      partyName: currentPartyName,
      joinedAt: partyJoinedAt,
      fallbackDate: new Date(),
    },
    partyNameChanges
  );

  return (
    <CareerHistory
      character={{
        careerHistory,
        currentOffice,
        countryId,
      }}
      currentOfficeLabel={currentOfficeLabel ?? ""}
      partyNames={partyNames}
      gameDateAnchor={gameDateAnchor}
      partyHistory={partyHistory}
    />
  );
}
