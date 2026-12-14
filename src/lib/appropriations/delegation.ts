import { ObjectId, type Db, type Document } from "mongodb";
import type { AuthUser } from "@/lib/auth";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { loadRuntimeCountryOffices } from "@/lib/countries/runtimeOffices";
import { getCharacterByUserId } from "@/lib/db/characterLookup";
import { getGovernmentFormationsCollection } from "@/lib/db/collections/governmentFormation";
import { officialsCountryScope } from "@/lib/db/electedOfficialScope";
import { cabinetMembersCollection } from "@/lib/db/repositories/cabinetMembers";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { parliamentaryGovernmentsCollection } from "@/lib/db/repositories/parliamentaryGovernments";
import { afterCommit } from "@/lib/db/sessionDb";
import { withAtomicStatusResult } from "@/lib/api/withAtomicStatusResult";
import {
  cycleAnchorContextFromGameState,
  getCycleAnchors,
} from "@/lib/elections/cycleAnchorContext";
import { createNotifications } from "@/lib/notifications";
import type { Character, OfficeType } from "@/lib/db/types";
import type { SupplyDrafterDelegation, SupplyState } from "./rules";
import {
  resolveCountryCycleAnchorTurn,
  resolveNationalBudgetProfile,
  type NationalBudgetProfile,
} from "./rules/countryBudgetProfile";

export interface NationalOmnibusAuthority {
  countryId?: CountryId;
  executiveTitle?: string;
  executiveCharacterId?: string | null;
  executiveName?: string | null;
  isExecutive?: boolean;
  /** Back-compat aliases retained for US callers and existing tests. */
  presidentCharacterId: string | null;
  presidentName: string | null;
  isPresident: boolean;
  isDelegate: boolean;
  canDraft: boolean;
  activeDelegation: SupplyDrafterDelegation | null;
}

export type UsOmnibusAuthority = NationalOmnibusAuthority;

export interface NationalDelegateCandidate {
  id: string;
  name: string;
  party?: string | null;
  homeState?: string | null;
  currentOffice?: string | null;
}

export type UsDelegateCandidate = NationalDelegateCandidate;

export interface NationalElectionCycle {
  anchorTurn: number | undefined;
  cycleTurns: number;
  durationYears: number;
  profile: NationalBudgetProfile;
}

export async function resolveNationalElectionCycle(
  db: Db,
  countryId: CountryId,
  presetOverride?: string
): Promise<NationalElectionCycle> {
  const game = await gameStateCollection(db).findOne(
    { _id: "current" },
    { projection: { startingYear: 1, preset: 1, preIterationTurns: 1, preIteration: 1 } }
  );
  const preset = presetOverride ?? game?.preset;
  const { config } = await loadRuntimeCountryOffices(db, countryId, preset);
  const profile = resolveNationalBudgetProfile(countryId, config);
  const anchors = getCycleAnchors(cycleAnchorContextFromGameState(game));
  const anchorTurn = resolveCountryCycleAnchorTurn(countryId, anchors);
  return {
    anchorTurn,
    cycleTurns: profile.electionCycleTurns,
    durationYears: profile.durationYears,
    profile,
  };
}

export async function resolveUsPresidentialAnchor(db: Db): Promise<number> {
  const game = await gameStateCollection(db).findOne(
    { _id: "current" },
    { projection: { startingYear: 1, preset: 1, preIterationTurns: 1, preIteration: 1 } }
  );
  return getCycleAnchors(cycleAnchorContextFromGameState(game)).president;
}

export interface SittingNationalExecutive {
  officialId: ObjectId | null;
  characterId: ObjectId;
  name: string;
  party?: string | null;
  officeType: string;
  executiveTitle: string;
  source: "electedOfficials" | "governmentFormations";
}

export async function resolveSittingNationalExecutive(
  db: Db,
  countryId: CountryId,
  presetOverride?: string
): Promise<SittingNationalExecutive | null> {
  const { config } = await loadRuntimeCountryOffices(db, countryId, presetOverride);
  const profile = resolveNationalBudgetProfile(countryId, config);

  if (profile.usesGovernmentFormation) {
    const [govFormation, govDoc] = await Promise.all([
      getGovernmentFormationsCollection(db).findOne(
        { _id: countryId },
        { projection: { pmCharacterId: 1 } }
      ),
      parliamentaryGovernmentsCollection(db).findOne(
        { _id: countryId },
        { projection: { pmCharacterId: 1 } }
      ),
    ]);
    const formationHasPmField =
      govFormation !== null && Object.prototype.hasOwnProperty.call(govFormation, "pmCharacterId");
    const pmCharId = formationHasPmField
      ? (govFormation?.pmCharacterId ?? null)
      : (govDoc?.pmCharacterId ?? null);
    if (pmCharId) {
      const char = await charactersCollection(db).findOne(
        { _id: pmCharId },
        { projection: { _id: 1, name: 1, party: 1 } }
      );
      if (char) {
        return {
          officialId: null,
          characterId: char._id,
          name: char.name,
          party: char.party ?? null,
          officeType: profile.executiveOfficeKey,
          executiveTitle: profile.executiveTitle,
          source: "governmentFormations",
        };
      }
    }
    if (formationHasPmField) {
      // Explicit vacancy in canonical governmentFormations: do not fall back to stale rows.
      return null;
    }
  }

  const official = await electedOfficialsCollection(db).findOne(
    {
      officeType: profile.executiveOfficeKey,
      characterId: { $ne: null },
      isNPP: { $ne: true },
      ...officialsCountryScope(countryId),
    },
    { projection: { _id: 1, characterId: 1, officeType: 1 } }
  );
  if (!official?.characterId) return null;
  const char = await charactersCollection(db).findOne(
    { _id: official.characterId },
    { projection: { _id: 1, name: 1, party: 1 } }
  );
  if (!char) return null;
  return {
    officialId: official._id,
    characterId: char._id,
    name: char.name,
    party: char.party ?? null,
    officeType: official.officeType,
    executiveTitle: profile.executiveTitle,
    source: "electedOfficials",
  };
}

export async function resolveSittingUsPresident(db: Db): Promise<{
  officialId: ObjectId;
  characterId: ObjectId;
  name: string;
} | null> {
  const exec = await resolveSittingNationalExecutive(db, "US");
  if (!exec || !exec.officialId) return null;
  return { officialId: exec.officialId, characterId: exec.characterId, name: exec.name };
}

export async function resolveNationalOmnibusAuthority(
  db: Db,
  countryId: CountryId,
  character: Pick<Character, "_id"> | null | undefined,
  supplyState?: SupplyState,
  presetOverride?: string
): Promise<NationalOmnibusAuthority> {
  const { config } = await loadRuntimeCountryOffices(db, countryId, presetOverride);
  const profile = resolveNationalBudgetProfile(countryId, config);
  const executive = await resolveSittingNationalExecutive(db, countryId, presetOverride);
  if (!executive) {
    return {
      countryId,
      executiveTitle: profile.executiveTitle,
      executiveCharacterId: null,
      executiveName: null,
      isExecutive: false,
      presidentCharacterId: null,
      presidentName: null,
      isPresident: false,
      isDelegate: false,
      canDraft: false,
      activeDelegation: null,
    };
  }
  const execId = executive.characterId.toString();
  const stored = supplyState?.drafterDelegation;
  const activeDelegation = stored && stored.presidentCharacterId === execId ? stored : null;
  const charId = character?._id.toString() ?? null;
  const isExecutive = charId !== null && charId === execId;
  const isDelegate =
    charId !== null && activeDelegation !== null && activeDelegation.delegateCharacterId === charId;
  let isFinanceMinister = false;
  if (charId !== null && !isExecutive && !isDelegate && config.financeMinisterCabinetId) {
    const minister = await cabinetMembersCollection(db).findOne(
      { countryId, positionId: config.financeMinisterCabinetId, characterId: character!._id },
      { projection: { _id: 1 } }
    );
    isFinanceMinister = Boolean(minister);
  }
  return {
    countryId,
    executiveTitle: profile.executiveTitle,
    executiveCharacterId: execId,
    executiveName: executive.name,
    isExecutive,
    presidentCharacterId: execId,
    presidentName: executive.name,
    isPresident: isExecutive,
    isDelegate,
    canDraft: isExecutive || isDelegate || isFinanceMinister,
    activeDelegation,
  };
}

export async function resolveUsOmnibusAuthority(
  db: Db,
  character: Pick<Character, "_id"> | null | undefined,
  supplyState?: SupplyState
): Promise<UsOmnibusAuthority> {
  return resolveNationalOmnibusAuthority(db, "US", character, supplyState);
}

function formatOfficeLabel(office: OfficeType | string | null | undefined): string | null {
  if (!office) return null;
  if (typeof office === "string") return office;
  switch (office.type) {
    case "president":
      return "President";
    case "vicePresident":
      return "Vice President";
    case "primeMinister":
      return "Prime Minister";
    case "chancellor":
      return "Chancellor";
    case "taoiseach":
      return "Taoiseach";
    case "premier":
      return "Premier";
    case "firstMinister":
      return "First Minister";
    case "house":
      return `House (${office.state})`;
    case "senate":
      return `Senate (${office.state})`;
    case "commons":
    case "caCommons":
      return `Commons (${office.state})`;
    case "bundestag":
      return `Bundestag (${office.state})`;
    case "shugiin":
      return `Shūgiin (${office.state})`;
    case "sangiin":
      return `Sangiin (${office.state})`;
    case "governor":
      return `Governor (${office.state})`;
    case "stateSenate":
      return `State Legislature (${office.state})`;
    case "usCabinet":
      return "positionId" in office && office.positionId
        ? `Cabinet (${office.positionId})`
        : "Cabinet";
    default:
      return "state" in office && office.state ? `${office.type} (${office.state})` : office.type;
  }
}

export async function listNationalDelegateCandidates(
  db: Db,
  countryId: CountryId,
  authUser: AuthUser,
  query?: string,
  presetOverride?: string
): Promise<{ status: number; body: Record<string, unknown> }> {
  const { config } = await loadRuntimeCountryOffices(db, countryId, presetOverride);
  const profile = resolveNationalBudgetProfile(countryId, config);
  const character = await getCharacterByUserId(db, authUser.userId);
  if (!character) {
    return {
      status: 403,
      body: { error: `Only the sitting ${profile.executiveTitle} can manage delegation.` },
    };
  }
  const executive = await resolveSittingNationalExecutive(db, countryId, presetOverride);
  if (!executive || !executive.characterId.equals(character._id)) {
    return {
      status: 403,
      body: { error: `Only the sitting ${profile.executiveTitle} can manage delegation.` },
    };
  }
  const trimmed = query?.trim() ?? "";
  const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const filter: Record<string, unknown> = {
    _id: { $ne: character._id },
    userId: { $exists: true },
    ...officialsCountryScope(countryId),
    ...(escaped ? { name: { $regex: escaped, $options: "i" } } : {}),
  };
  const rows = await charactersCollection(db)
    .find(filter, {
      projection: { _id: 1, name: 1, party: 1, homeState: 1, currentOffice: 1 },
    })
    .sort({ name: 1 })
    .limit(100)
    .toArray();
  const candidates: NationalDelegateCandidate[] = rows.map((row) => ({
    id: row._id.toString(),
    name: row.name,
    party: row.party ?? null,
    homeState: row.homeState ?? null,
    currentOffice: formatOfficeLabel(row.currentOffice),
  }));
  return { status: 200, body: { candidates } };
}

export async function listUsDelegateCandidates(
  db: Db,
  authUser: AuthUser,
  query?: string
): Promise<{ status: number; body: Record<string, unknown> }> {
  return listNationalDelegateCandidates(db, "US", authUser, query);
}

export async function setNationalOmnibusDelegate(
  db: Db,
  countryId: CountryId,
  authUser: AuthUser,
  delegateCharacterId: string | null,
  currentTurn: number,
  presetOverride?: string
): Promise<{ status: number; body: Record<string, unknown> }> {
  return withAtomicStatusResult(db, async (tx) => {
    const cycle = await resolveNationalElectionCycle(tx, countryId, presetOverride);
    const { profile } = cycle;
    const countryName = COUNTRY_CONFIGS[countryId]?.name ?? countryId;
    const character = await getCharacterByUserId(tx, authUser.userId);
    if (!character) {
      return {
        status: 403,
        body: {
          error: `Only the sitting ${profile.executiveTitle} can delegate ${profile.cosmetic.shortMeasureNoun} drafting.`,
        },
      };
    }
    const executive = await resolveSittingNationalExecutive(tx, countryId, presetOverride);
    if (!executive || !executive.characterId.equals(character._id)) {
      return {
        status: 403,
        body: {
          error: `Only the sitting ${profile.executiveTitle} can delegate ${profile.cosmetic.shortMeasureNoun} drafting.`,
        },
      };
    }
    if (executive.source === "electedOfficials" && executive.officialId) {
      const fence = await electedOfficialsCollection<Document>(tx).updateOne(
        {
          _id: executive.officialId,
          characterId: character._id,
          officeType: executive.officeType,
        },
        { $inc: { omnibusDelegationRevision: 1 } }
      );
      if (!fence.matchedCount) {
        return {
          status: 409,
          body: { error: `The ${profile.executiveTitle} office changed. Refresh and try again.` },
        };
      }
    } else if (executive.source === "governmentFormations") {
      const fence = await getGovernmentFormationsCollection(tx).updateOne(
        { _id: countryId, pmCharacterId: character._id },
        { $inc: { omnibusDelegationRevision: 1 } }
      );
      if (!fence.matchedCount) {
        return {
          status: 409,
          body: { error: `The ${profile.executiveTitle} office changed. Refresh and try again.` },
        };
      }
    }

    const budgets = federalBudgetCollection<{
      _id: string;
      countryId?: string;
      legislativeSupply?: SupplyState;
    }>(tx);
    const budgetId = getNationalBudgetId(countryId);
    const budget = await budgets.findOne(
      { _id: budgetId },
      { projection: { _id: 1, legislativeSupply: 1 } }
    );
    if (!budget) {
      return { status: 404, body: { error: `${countryName} budget not found.` } };
    }

    const prior = budget.legislativeSupply;
    const anchor = prior?.presidentialAnchorTurn ?? cycle.anchorTurn;

    if (!delegateCharacterId || delegateCharacterId === character._id.toString()) {
      const nextState: SupplyState = {
        revision: (prior?.revision ?? 0) + 1,
        grants: prior?.grants ?? [],
        ...(prior?.carryForwardOnLapse ? { carryForwardOnLapse: true } : {}),
        ...(anchor !== undefined ? { presidentialAnchorTurn: anchor } : {}),
        electionCycleTurns: cycle.cycleTurns,
      };
      const write = await budgets.updateOne(
        {
          _id: budget._id,
          "legislativeSupply.revision": prior?.revision ?? { $exists: false },
        },
        { $set: { legislativeSupply: nextState } }
      );
      if (write.matchedCount !== 1) {
        return {
          status: 409,
          body: { error: "Appropriations state changed. Refresh and try again." },
        };
      }
      return { status: 200, body: { delegation: null } };
    }

    if (!ObjectId.isValid(delegateCharacterId)) {
      return { status: 400, body: { error: "Invalid delegate character ID." } };
    }
    const target = await charactersCollection(tx).findOne(
      {
        _id: new ObjectId(delegateCharacterId),
        userId: { $exists: true },
        ...officialsCountryScope(countryId),
      },
      { projection: { _id: 1, userId: 1, name: 1 } }
    );
    if (!target) {
      return {
        status: 404,
        body: { error: `Choose an active ${countryName} player character to delegate drafting.` },
      };
    }

    const delegation: SupplyDrafterDelegation = {
      presidentCharacterId: character._id.toString(),
      delegateCharacterId: target._id.toString(),
      delegateName: target.name,
      delegatedAtTurn: currentTurn,
    };
    const nextState: SupplyState = {
      revision: (prior?.revision ?? 0) + 1,
      grants: prior?.grants ?? [],
      ...(prior?.carryForwardOnLapse ? { carryForwardOnLapse: true } : {}),
      ...(anchor !== undefined ? { presidentialAnchorTurn: anchor } : {}),
      electionCycleTurns: cycle.cycleTurns,
      drafterDelegation: delegation,
    };
    const write = await budgets.updateOne(
      {
        _id: budget._id,
        "legislativeSupply.revision": prior?.revision ?? { $exists: false },
      },
      { $set: { legislativeSupply: nextState } }
    );
    if (write.matchedCount !== 1) {
      return {
        status: 409,
        body: { error: "Appropriations state changed. Refresh and try again." },
      };
    }

    if (target.userId) {
      await afterCommit(tx, () =>
        createNotifications([
          {
            userId: target.userId,
            type: "system",
            title: `${profile.cosmetic.workbenchTitle} drafting delegated`,
            message: `${profile.executiveTitle} ${character.name} has delegated you to write and introduce the ${profile.cosmetic.measureLabel} into the ${profile.originChamberName}.`,
            metadata: {
              type: "omnibus_drafting_delegated",
              countryId,
              recipientCharacterId: target._id.toString(),
            },
          },
        ])
      );
    }

    return { status: 200, body: { delegation } };
  });
}

export async function setUsOmnibusDelegate(
  db: Db,
  authUser: AuthUser,
  delegateCharacterId: string | null,
  currentTurn: number
): Promise<{ status: number; body: Record<string, unknown> }> {
  return setNationalOmnibusDelegate(db, "US", authUser, delegateCharacterId, currentTurn);
}
