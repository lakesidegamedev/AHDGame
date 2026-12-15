import { parse, TYPE, type MessageFormatElement } from "@formatjs/icu-messageformat-parser";
import { describe, expect, it } from "vitest";
import authEn from "../../messages/en/auth.json";
import authDe from "../../messages/de/auth.json";
import corporationsEn from "../../messages/en/corporations.json";
import corporationsDe from "../../messages/de/corporations.json";
import electionsEn from "../../messages/en/elections.json";
import electionsDe from "../../messages/de/elections.json";
import governmentConfidenceEn from "../../messages/en/governmentConfidence.json";
import governmentConfidenceDe from "../../messages/de/governmentConfidence.json";
import centralBankEn from "../../messages/en/centralBank.json";
import centralBankDe from "../../messages/de/centralBank.json";
import navEn from "../../messages/en/nav.json";
import navDe from "../../messages/de/nav.json";
import appropriationsEn from "../../messages/en/appropriations.json";
import appropriationsDe from "../../messages/de/appropriations.json";
import partiesEn from "../../messages/en/parties.json";
import partiesDe from "../../messages/de/parties.json";
import settingsEn from "../../messages/en/settings.json";
import settingsDe from "../../messages/de/settings.json";

type Tree = { [key: string]: string | Tree };

function get(tree: Tree, path: string): string | undefined {
  let node: string | Tree | undefined = tree;
  for (const part of path.split(".")) {
    if (typeof node !== "object") return undefined;
    node = node[part];
  }
  return typeof node === "string" ? node : undefined;
}

function argumentNames(message: string): string[] {
  const names = new Set<string>();
  function collect(elements: MessageFormatElement[]) {
    for (const element of elements) {
      if (element.type === TYPE.literal || element.type === TYPE.pound) continue;
      names.add(element.value);
      if (element.type === TYPE.select || element.type === TYPE.plural) {
        Object.values(element.options).forEach(({ value }) => collect(value));
      }
      if (element.type === TYPE.tag) collect(element.children);
    }
  }
  collect(parse(message));
  return [...names].sort();
}

// Keys that must exist in German. Add new player-facing keys here as they land.
const CORPORATIONS = [
  "corporations.supplyAgreements.directDeskNote",
  "corporations.supplyAgreements.negotiation.moneyMarket",
  "corporations.supplyAgreements.negotiation.moneyRange",
  "corporations.supplyAgreements.negotiation.moneyBuyerSide",
  "corporations.supplyAgreements.negotiation.moneySellerSide",
  "corporations.supplyAgreements.negotiation.moneyPerDay",
  "corporations.sectorInvestment.freightNoneEstimate",
  "corporations.sectorInvestment.forecastUnavailableReasons.noCapacity",
  "corporations.sectorInvestment.forecastUnavailableReasons.notRun",
  "corporations.sectorInvestment.forecastUnavailableReasons.mothballed",
  "corporations.sectorInvestment.forecastUnavailableReasons.ramping",
  "corporations.sectorInvestment.forecastUnavailableReasons.transition",
  "corporations.sectorInvestment.forecastUnavailableReasons.upkeepBasis",
  "corporations.sectorInvestment.forecastUnavailableReasons.other",
  "corporations.sectorInvestment.noExtraBuyersNote",
  "corporations.sectorInvestment.warnFreight",
  "corporations.sectorInvestment.invalidBuildCount",
  "corporations.sectorInvestment.missingBuildPrice",
  "corporations.sectorInvestment.marketReadout.headlineCapacityUnknown",
  "corporations.sectorInvestment.marketReadout.chipCapacityUnknown",
  "corporations.sectorInvestment.marketReadout.detailCapacityUnknown",
  "corporations.sectorInvestment.marketReadout.headlineIncomplete",
  "corporations.sectorInvestment.marketReadout.idleOutput",
  "corporations.sectorInvestment.marketReadout.remainingOrders",
  "corporations.sectorInvestment.marketReadout.noRemainingOrders",
  "corporations.sectorInvestment.marketReadout.chipIdle",
  "corporations.sectorInvestment.marketReadout.detailIdle",
  "corporations.sectorInvestment.marketReadout.nationalQueue",
  "corporations.sectorInvestment.marketReadout.regionalQueue",
  "corporations.sectorInvestment.marketReadout.belowOne",
  "corporations.sectorInvestment.marketReadout.queuedUnits",
  "corporations.sectorInvestment.marketReadout.uncertainTiming",
  "corporations.sectorInvestment.marketReadout.scheduledCompletion",
  "corporations.sectorInvestment.marketReadout.nationalMarket",
  "corporations.sectorInvestment.marketReadout.regionalUnmet",
  "corporations.sectorInvestment.marketReadout.orderedFilled",
  "corporations.sectorInvestment.marketReadout.barLabel",
  "corporations.sectorInvestment.marketReadout.detailWaiting",
  "corporations.sectorInvestment.marketReadout.sidebarCapped",
  "corporations.sectorInvestment.marketReadout.capNote",
  "corporations.sectorInvestment.marketReadout.headlineSomeRoom",
  "corporations.sectorInvestment.marketReadout.detailPartialRoom",
  ...collectLeafKeys(corporationsEn.corporations.marketGroups, "corporations.marketGroups"),
  "corporations.runHold.stoppedByInput",
  "corporations.runHold.stoppedByInputHelp",
  "corporations.prospecting.loading",
  "corporations.prospecting.empty",
  "corporations.prospecting.emptyInState",
  "corporations.prospecting.sectionInState",
  "corporations.prospecting.sectionOtherStates",
  "corporations.prospecting.activeHeading",
  "corporations.prospecting.recentHeading",
  "corporations.prospecting.surveyActiveBadge",
  "corporations.prospecting.resolvingNextTurn",
  "corporations.prospecting.resolvingTurn",
  "corporations.prospecting.completesTurn",
  "corporations.prospecting.turnsProgress",
  "corporations.prospecting.struckDeposits",
  "corporations.prospecting.cameUpDry",
  "corporations.prospecting.resolvedOnTurn",
  "corporations.prospecting.sponsorYourCompany",
  "corporations.prospecting.sponsorCorporation",
  "corporations.prospecting.sponsorFederal",
  "corporations.prospecting.sponsorState",
  "corporations.prospecting.sponsorYoursSuffix",
  "corporations.prospecting.treasuryTitle",
  "corporations.prospecting.treasuryDescription",
  "corporations.prospecting.treasuryFundButton",
  "corporations.prospecting.treasuryScopeAria",
  "corporations.prospecting.treasuryFilterFederal",
  "corporations.prospecting.treasuryFilterAll",
  "corporations.prospecting.treasuryEmptyFederal",
  "corporations.prospecting.treasuryShowAllAction",
  "corporations.bankingHub.scopeAriaLabel",
  "corporations.bankingHub.countryCount",
  "corporations.bankingHub.allCountriesCount",
  "corporations.bankingHub.charteredInScope",
  "corporations.bankingHub.charteredTotal",
  "corporations.bankingHub.noDomesticTitle",
  "corporations.bankingHub.noDomesticDescription",
  "corporations.bankingHub.showAllCountries",
  ...Object.keys(corporationsEn.corporations.quarterlyReports).map(
    (k) => `corporations.quarterlyReports.${k}`
  ),
  ...Object.keys(corporationsEn.corporations.board).map((k) => `corporations.board.${k}`),
  ...Object.keys(corporationsEn.corporations.retailSite).map((k) => `corporations.retailSite.${k}`),
  ...Object.keys(corporationsEn.corporations.ceoSupplyContracts).map(
    (k) => `corporations.ceoSupplyContracts.${k}`
  ),
  ...Object.keys(corporationsEn.corporations.storeShelfLedger).map(
    (k) => `corporations.storeShelfLedger.${k}`
  ),
  ...Object.entries(corporationsEn.corporations.group.mandate).flatMap(([k, v]) =>
    typeof v === "string"
      ? [`corporations.group.mandate.${k}`]
      : Object.keys(v).map((sub) => `corporations.group.mandate.${k}.${sub}`)
  ),
  ...Object.entries(corporationsEn.corporations.group.fundedSupply).flatMap(([k, v]) =>
    typeof v === "string"
      ? [`corporations.group.fundedSupply.${k}`]
      : Object.keys(v).map((sub) => `corporations.group.fundedSupply.${k}.${sub}`)
  ),
];

const ELECTIONS = [
  ...collectLeafKeys(electionsEn.elections.atlas, "elections.atlas"),
  "elections.campaignTargeting.unitCost",
  "elections.campaignManager.finder.showUnopposed",
  "elections.campaignManager.finder.hideUnopposed",
  "elections.campaignManager.race.primaryShareNote",
  "elections.campaignManager.chart.loading",
  "elections.campaignManager.map.legendScale",
  "elections.campaignManager.map.legendScalePrimary",
];

const GOVERNMENT_CONFIDENCE = [
  "governmentConfidence.title",
  "governmentConfidence.history.points",
  "governmentConfidence.history.turn",
];

const CENTRAL_BANK = [
  "centralBank.layout.label",
  "centralBank.layout.ariaLabel",
  "centralBank.layout.separated",
  "centralBank.layout.combined",
  "centralBank.layout.allTools",
  "centralBank.combined.jumpNavAria",
  "centralBank.combined.jumpTo",
  "centralBank.combined.jump.policyCommittee",
  "centralBank.combined.jump.policyMandate",
  "centralBank.combined.jump.money",
  "centralBank.combined.jump.fx",
  "centralBank.combined.jump.supervision",
  "centralBank.combined.jump.macro",
  "centralBank.combined.sections.policyCommitteeTitle",
  "centralBank.combined.sections.policyMandateTitle",
  "centralBank.combined.sections.policyDescription",
  "centralBank.combined.sections.moneyTitle",
  "centralBank.combined.sections.moneyDescription",
  "centralBank.combined.sections.fxTitle",
  "centralBank.combined.sections.fxDescription",
  "centralBank.combined.sections.supervisionTitle",
  "centralBank.combined.sections.supervisionDescription",
  "centralBank.combined.sections.macroTitle",
  "centralBank.combined.sections.macroDescription",
  "centralBank.combined.mandateTitle",
  "centralBank.combined.mandateMeta",
  "centralBank.combined.economicTrendsTitle",
  "centralBank.combined.inflationDriversTitle",
  "centralBank.combined.inflationDriversMetaV2",
  "centralBank.combined.inflationDriversMeta",
  "centralBank.creditRatingScale.title",
  "centralBank.creditRatingScale.meta",
  "centralBank.creditRatingScale.rating",
  "centralBank.creditRatingScale.spread",
  "centralBank.creditRatingScale.effectiveRate",
];

const NAV = [
  "nav.menus.nation.federalReserve",
  "nav.menus.nation.federalReserveFomc",
  "nav.menus.nation.centralBankSeat",
  "nav.menus.nation.centralBankCommittee",
  "nav.desktop.descriptions.centralBankSeat",
];

function collectLeafKeys(tree: Tree, prefix = ""): string[] {
  const keys: string[] = [];
  for (const [k, v] of Object.entries(tree)) {
    const next = prefix ? `${prefix}.${k}` : k;
    if (typeof v === "string") keys.push(next);
    else if (v && typeof v === "object") keys.push(...collectLeafKeys(v, next));
  }
  return keys;
}

const APPROPRIATIONS = collectLeafKeys(appropriationsEn as unknown as Tree);
const PARTIES_EXPULSION = Object.keys(partiesEn.parties.expulsion).map(
  (k) => `parties.expulsion.${k}`
);
const SETTINGS_PARTY_NOTIFICATIONS = [
  "settings.notifications.types.party_unbanned",
  "settings.notifications.types.party_expel_vote_opened",
];

describe.each([
  ["auth", ["auth.landing.metaDescription"], authEn, authDe],
  ["corporations", CORPORATIONS, corporationsEn, corporationsDe],
  ["elections", ELECTIONS, electionsEn, electionsDe],
  ["governmentConfidence", GOVERNMENT_CONFIDENCE, governmentConfidenceEn, governmentConfidenceDe],
  ["centralBank", CENTRAL_BANK, centralBankEn, centralBankDe],
  ["nav", NAV, navEn, navDe],
  ["appropriations", APPROPRIATIONS, appropriationsEn, appropriationsDe],
  ["parties.expulsion", PARTIES_EXPULSION, partiesEn, partiesDe],
  ["settings.notifications", SETTINGS_PARTY_NOTIFICATIONS, settingsEn, settingsDe],
] as Array<[string, string[], Tree, Tree]>)("German parity: %s", (_n, keys, en, de) => {
  it.each(keys)("%s is translated with the same placeholders", (key) => {
    const english = get(en, key);
    const german = get(de, key);
    expect(english, "English key exists").toBeDefined();
    expect(german, "German key exists").toBeDefined();
    expect(argumentNames(german as string)).toEqual(argumentNames(english as string));
  });
});
