import { parse, TYPE, type MessageFormatElement } from "@formatjs/icu-messageformat-parser";
import { describe, expect, it } from "vitest";
import appropriationsEn from "../../messages/en/appropriations.json";
import authEn from "../../messages/en/auth.json";
import centralBankEn from "../../messages/en/centralBank.json";
import contestsEn from "../../messages/en/contests.json";
import corporationsEn from "../../messages/en/corporations.json";
import economyHistoryEn from "../../messages/en/economyHistory.json";
import electionsEn from "../../messages/en/elections.json";
import governmentConfidenceEn from "../../messages/en/governmentConfidence.json";
import layoutEn from "../../messages/en/layout.json";
import legislationEn from "../../messages/en/legislation.json";
import navEn from "../../messages/en/nav.json";
import partiesEn from "../../messages/en/parties.json";
import profileEn from "../../messages/en/profile.json";
import settingsEn from "../../messages/en/settings.json";
import tutorialEn from "../../messages/en/tutorial.json";
import worldConflictsEn from "../../messages/en/worldConflicts.json";
import worldOrganizationsEn from "../../messages/en/worldOrganizations.json";

import appropriationsDe from "../../messages/de/appropriations.json";
import authDe from "../../messages/de/auth.json";
import centralBankDe from "../../messages/de/centralBank.json";
import contestsDe from "../../messages/de/contests.json";
import corporationsDe from "../../messages/de/corporations.json";
import economyHistoryDe from "../../messages/de/economyHistory.json";
import electionsDe from "../../messages/de/elections.json";
import governmentConfidenceDe from "../../messages/de/governmentConfidence.json";
import layoutDe from "../../messages/de/layout.json";
import legislationDe from "../../messages/de/legislation.json";
import navDe from "../../messages/de/nav.json";
import partiesDe from "../../messages/de/parties.json";
import profileDe from "../../messages/de/profile.json";
import settingsDe from "../../messages/de/settings.json";
import tutorialDe from "../../messages/de/tutorial.json";
import worldConflictsDe from "../../messages/de/worldConflicts.json";
import worldOrganizationsDe from "../../messages/de/worldOrganizations.json";

import appropriationsEs from "../../messages/es/appropriations.json";
import authEs from "../../messages/es/auth.json";
import centralBankEs from "../../messages/es/centralBank.json";
import contestsEs from "../../messages/es/contests.json";
import corporationsEs from "../../messages/es/corporations.json";
import economyHistoryEs from "../../messages/es/economyHistory.json";
import electionsEs from "../../messages/es/elections.json";
import governmentConfidenceEs from "../../messages/es/governmentConfidence.json";
import layoutEs from "../../messages/es/layout.json";
import legislationEs from "../../messages/es/legislation.json";
import navEs from "../../messages/es/nav.json";
import partiesEs from "../../messages/es/parties.json";
import profileEs from "../../messages/es/profile.json";
import settingsEs from "../../messages/es/settings.json";
import tutorialEs from "../../messages/es/tutorial.json";
import worldConflictsEs from "../../messages/es/worldConflicts.json";
import worldOrganizationsEs from "../../messages/es/worldOrganizations.json";

import appropriationsFr from "../../messages/fr/appropriations.json";
import authFr from "../../messages/fr/auth.json";
import centralBankFr from "../../messages/fr/centralBank.json";
import contestsFr from "../../messages/fr/contests.json";
import corporationsFr from "../../messages/fr/corporations.json";
import economyHistoryFr from "../../messages/fr/economyHistory.json";
import electionsFr from "../../messages/fr/elections.json";
import governmentConfidenceFr from "../../messages/fr/governmentConfidence.json";
import layoutFr from "../../messages/fr/layout.json";
import legislationFr from "../../messages/fr/legislation.json";
import navFr from "../../messages/fr/nav.json";
import partiesFr from "../../messages/fr/parties.json";
import profileFr from "../../messages/fr/profile.json";
import settingsFr from "../../messages/fr/settings.json";
import tutorialFr from "../../messages/fr/tutorial.json";
import worldConflictsFr from "../../messages/fr/worldConflicts.json";
import worldOrganizationsFr from "../../messages/fr/worldOrganizations.json";

import appropriationsPt from "../../messages/pt/appropriations.json";
import authPt from "../../messages/pt/auth.json";
import centralBankPt from "../../messages/pt/centralBank.json";
import contestsPt from "../../messages/pt/contests.json";
import corporationsPt from "../../messages/pt/corporations.json";
import economyHistoryPt from "../../messages/pt/economyHistory.json";
import electionsPt from "../../messages/pt/elections.json";
import governmentConfidencePt from "../../messages/pt/governmentConfidence.json";
import layoutPt from "../../messages/pt/layout.json";
import legislationPt from "../../messages/pt/legislation.json";
import navPt from "../../messages/pt/nav.json";
import partiesPt from "../../messages/pt/parties.json";
import profilePt from "../../messages/pt/profile.json";
import settingsPt from "../../messages/pt/settings.json";
import tutorialPt from "../../messages/pt/tutorial.json";
import worldConflictsPt from "../../messages/pt/worldConflicts.json";
import worldOrganizationsPt from "../../messages/pt/worldOrganizations.json";

import appropriationsIt from "../../messages/it/appropriations.json";
import authIt from "../../messages/it/auth.json";
import centralBankIt from "../../messages/it/centralBank.json";
import contestsIt from "../../messages/it/contests.json";
import corporationsIt from "../../messages/it/corporations.json";
import economyHistoryIt from "../../messages/it/economyHistory.json";
import electionsIt from "../../messages/it/elections.json";
import governmentConfidenceIt from "../../messages/it/governmentConfidence.json";
import layoutIt from "../../messages/it/layout.json";
import legislationIt from "../../messages/it/legislation.json";
import navIt from "../../messages/it/nav.json";
import partiesIt from "../../messages/it/parties.json";
import profileIt from "../../messages/it/profile.json";
import settingsIt from "../../messages/it/settings.json";
import tutorialIt from "../../messages/it/tutorial.json";
import worldConflictsIt from "../../messages/it/worldConflicts.json";
import worldOrganizationsIt from "../../messages/it/worldOrganizations.json";

type Tree = { [key: string]: string | Tree };
type NamespaceCatalog = Record<string, Tree>;

const EN_CATALOGS: NamespaceCatalog = {
  appropriations: appropriationsEn as Tree,
  auth: authEn as Tree,
  centralBank: centralBankEn as Tree,
  contests: contestsEn as Tree,
  corporations: corporationsEn as Tree,
  economyHistory: economyHistoryEn as Tree,
  elections: electionsEn as Tree,
  governmentConfidence: governmentConfidenceEn as Tree,
  layout: layoutEn as Tree,
  legislation: legislationEn as Tree,
  nav: navEn as Tree,
  parties: partiesEn as Tree,
  profile: profileEn as Tree,
  settings: settingsEn as Tree,
  tutorial: tutorialEn as Tree,
  worldConflicts: worldConflictsEn as Tree,
  worldOrganizations: worldOrganizationsEn as Tree,
};

const TARGET_CATALOGS: Record<string, NamespaceCatalog> = {
  de: {
    appropriations: appropriationsDe as Tree,
    auth: authDe as Tree,
    centralBank: centralBankDe as Tree,
    contests: contestsDe as Tree,
    corporations: corporationsDe as Tree,
    economyHistory: economyHistoryDe as Tree,
    elections: electionsDe as Tree,
    governmentConfidence: governmentConfidenceDe as Tree,
    layout: layoutDe as Tree,
    legislation: legislationDe as Tree,
    nav: navDe as Tree,
    parties: partiesDe as Tree,
    profile: profileDe as Tree,
    settings: settingsDe as Tree,
    tutorial: tutorialDe as Tree,
    worldConflicts: worldConflictsDe as Tree,
    worldOrganizations: worldOrganizationsDe as Tree,
  },
  es: {
    appropriations: appropriationsEs as Tree,
    auth: authEs as Tree,
    centralBank: centralBankEs as Tree,
    contests: contestsEs as Tree,
    corporations: corporationsEs as Tree,
    economyHistory: economyHistoryEs as Tree,
    elections: electionsEs as Tree,
    governmentConfidence: governmentConfidenceEs as Tree,
    layout: layoutEs as Tree,
    legislation: legislationEs as Tree,
    nav: navEs as Tree,
    parties: partiesEs as Tree,
    profile: profileEs as Tree,
    settings: settingsEs as Tree,
    tutorial: tutorialEs as Tree,
    worldConflicts: worldConflictsEs as Tree,
    worldOrganizations: worldOrganizationsEs as Tree,
  },
  fr: {
    appropriations: appropriationsFr as Tree,
    auth: authFr as Tree,
    centralBank: centralBankFr as Tree,
    contests: contestsFr as Tree,
    corporations: corporationsFr as Tree,
    economyHistory: economyHistoryFr as Tree,
    elections: electionsFr as Tree,
    governmentConfidence: governmentConfidenceFr as Tree,
    layout: layoutFr as Tree,
    legislation: legislationFr as Tree,
    nav: navFr as Tree,
    parties: partiesFr as Tree,
    profile: profileFr as Tree,
    settings: settingsFr as Tree,
    tutorial: tutorialFr as Tree,
    worldConflicts: worldConflictsFr as Tree,
    worldOrganizations: worldOrganizationsFr as Tree,
  },
  pt: {
    appropriations: appropriationsPt as Tree,
    auth: authPt as Tree,
    centralBank: centralBankPt as Tree,
    contests: contestsPt as Tree,
    corporations: corporationsPt as Tree,
    economyHistory: economyHistoryPt as Tree,
    elections: electionsPt as Tree,
    governmentConfidence: governmentConfidencePt as Tree,
    layout: layoutPt as Tree,
    legislation: legislationPt as Tree,
    nav: navPt as Tree,
    parties: partiesPt as Tree,
    profile: profilePt as Tree,
    settings: settingsPt as Tree,
    tutorial: tutorialPt as Tree,
    worldConflicts: worldConflictsPt as Tree,
    worldOrganizations: worldOrganizationsPt as Tree,
  },
  it: {
    appropriations: appropriationsIt as Tree,
    auth: authIt as Tree,
    centralBank: centralBankIt as Tree,
    contests: contestsIt as Tree,
    corporations: corporationsIt as Tree,
    economyHistory: economyHistoryIt as Tree,
    elections: electionsIt as Tree,
    governmentConfidence: governmentConfidenceIt as Tree,
    layout: layoutIt as Tree,
    legislation: legislationIt as Tree,
    nav: navIt as Tree,
    parties: partiesIt as Tree,
    profile: profileIt as Tree,
    settings: settingsIt as Tree,
    tutorial: tutorialIt as Tree,
    worldConflicts: worldConflictsIt as Tree,
    worldOrganizations: worldOrganizationsIt as Tree,
  },
};

function collectLeaves(tree: Tree, prefix = ""): Map<string, string> {
  const leaves = new Map<string, string>();
  for (const [k, v] of Object.entries(tree)) {
    const next = prefix ? `${prefix}.${k}` : k;
    if (typeof v === "string") leaves.set(next, v);
    else if (v && typeof v === "object") {
      for (const [childKey, childVal] of collectLeaves(v, next)) {
        leaves.set(childKey, childVal);
      }
    }
  }
  return leaves;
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

const NAMESPACES = Object.keys(EN_CATALOGS).sort();

describe("i18n catalog parity", () => {
  it("keeps English catalogs free of em and en dashes", () => {
    const offenders: string[] = [];
    for (const ns of NAMESPACES) {
      for (const [key, value] of collectLeaves(EN_CATALOGS[ns])) {
        if (value.includes("\u2013") || value.includes("\u2014")) {
          offenders.push(`${ns}:${key}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  describe.each(Object.entries(TARGET_CATALOGS))("locale: %s", (locale, catalogs) => {
    it.each(NAMESPACES)(
      "%s has 100% key parity, matching ICU placeholders, and no em/en dashes",
      (ns) => {
        const enLeaves = collectLeaves(EN_CATALOGS[ns]);
        const targetLeaves = collectLeaves(catalogs[ns]);
        const missing: string[] = [];
        const extra: string[] = [];
        const badPlaceholders: string[] = [];
        const parseErrors: string[] = [];
        const badDashes: string[] = [];

        for (const [key, enVal] of enLeaves) {
          const targetVal = targetLeaves.get(key);
          if (targetVal === undefined) {
            missing.push(key);
            continue;
          }
          if (targetVal.includes("\u2013") || targetVal.includes("\u2014")) {
            badDashes.push(key);
          }
          try {
            const enArgs = argumentNames(enVal);
            const targetArgs = argumentNames(targetVal);
            if (JSON.stringify(enArgs) !== JSON.stringify(targetArgs)) {
              badPlaceholders.push(
                `${key} (en: [${enArgs.join(",")}], ${locale}: [${targetArgs.join(",")}])`
              );
            }
          } catch (err) {
            parseErrors.push(`${key}: ${err instanceof Error ? err.message : String(err)}`);
          }
        }

        for (const key of targetLeaves.keys()) {
          if (!enLeaves.has(key)) extra.push(key);
        }

        expect(missing, `missing keys in ${locale}/${ns}.json`).toEqual([]);
        expect(extra, `extra keys in ${locale}/${ns}.json`).toEqual([]);
        expect(badDashes, `em/en dashes in ${locale}/${ns}.json`).toEqual([]);
        expect(parseErrors, `ICU parse errors in ${locale}/${ns}.json`).toEqual([]);
        expect(badPlaceholders, `ICU placeholder mismatch in ${locale}/${ns}.json`).toEqual([]);
      }
    );
  });
});
