import { createHash } from "node:crypto";
import { loadSupplyStatements } from "./statement";
import { projectSupplyStatement } from "./rules/statement";
import {
  nationalOmnibusBillSummary,
  nationalOmnibusBillTitle,
  resolveNationalBudgetProfile,
} from "./rules/countryBudgetProfile";
import {
  usAppropriationBillTitle,
  type USAppropriationId,
} from "@/lib/countries/us/appropriations";
import { OMNIBUS_YEARS } from "./rules";
import { MongoBulkWriteError, ObjectId, type AnyBulkWriteOperation, type Db } from "mongodb";
import { FEDERAL_SUPPLY_PARTY_NPP_INDEX } from "@/lib/legislature/nationalPartyNppIndex";
import { COUNTRY_CONFIGS, getCountryConfig, type CountryId } from "@/lib/constants/countries";
import { getOfficeTypeForChamber } from "@/lib/legislature/chamberOfficeType";
import { getNationalDocId } from "@/lib/constants/nationalScope";
import {
  NATIONAL_TERMINAL_STATUSES,
  STATE_TERMINAL_STATUSES,
} from "@/lib/congress/billProposalLimits";
import { getCountryStateCollection } from "@/lib/db/collections/countryState";
import { getGovernmentFormationsCollection } from "@/lib/db/collections/governmentFormation";
import { isUsFloorLeadershipCountry } from "@/lib/countries/us/elections/floorLeadership";
import { northernIrelandAssemblyAllows } from "@/lib/countries/uk/northernIreland/service";
import { officialsCountryScope } from "@/lib/db/electedOfficialScope";
import { billsCollection } from "@/lib/db/repositories/bills";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { stateBillsCollection } from "@/lib/db/repositories/stateBills";
import type { Bill, StateBill, ElectedOfficial } from "@/lib/db/types";
import { caretakerBlocksBill } from "@/lib/elections/rules/caretaker";
import { hasPartyNppSeats } from "@/lib/legislature/rules/partyNppProposal";
import { NPP_BILL_VOTING_DURATION_HOURS } from "@/lib/nppAutonomy/constants";

export interface BaselineBillTarget {
  countryId: CountryId;
  stateId?: string;
  chamber: string;
  officeType: string;
  fallbackOfficeType?: string;
  periodStart: number;
  packageId?: USAppropriationId;
  omnibus?: boolean;
  durationYears?: number;
}

function seatKey(countryId: CountryId, office: string, state?: string) {
  return JSON.stringify([countryId, office, state ?? null]);
}

async function fileNationalBaselines(db: Db, operations: AnyBulkWriteOperation<Bill>[]) {
  if (!operations.length) return 0;
  try {
    const write = await billsCollection(db).bulkWrite(operations, { ordered: false });
    return write.upsertedCount;
  } catch (error) {
    if (!(error instanceof MongoBulkWriteError) || error.result.getWriteConcernError()) throw error;
    const failures = Array.isArray(error.writeErrors) ? error.writeErrors : [error.writeErrors];
    // A turn retry or a chair can claim an individual package while the other measures are being filed.
    if (
      !failures.length ||
      failures.some(
        (f) =>
          f.code !== 11000 ||
          ![FEDERAL_SUPPLY_PARTY_NPP_INDEX.options.name, "_id_"].some((index) =>
            f.errmsg?.includes("index: " + index + " dup key:")
          )
      )
    )
      throw error;
    return error.result.upsertedCount;
  }
}

export async function tableBaselineBills(
  db: Db,
  proposed: BaselineBillTarget[],
  turn: number,
  preset?: string
) {
  const northernIreland = proposed.find(
    (t) => t.countryId === COUNTRY_CONFIGS.UK.id && t.stateId === "NIR"
  );
  const targets =
    northernIreland && !(await northernIrelandAssemblyAllows(db, northernIreland.countryId, "NIR"))
      ? proposed.filter((t) => t !== northernIreland)
      : proposed;
  if (!targets.length) return 0;
  const constituencies = new Map(
    targets.map((t) => [seatKey(t.countryId, t.officeType, t.stateId), t])
  );
  const nationalCountries = [...new Set(targets.filter((t) => !t.stateId).map((t) => t.countryId))];
  const offices = await electedOfficialsCollection(db)
    .find(
      {
        isNPP: true,
        nppId: { $ne: null },
        $or: [...constituencies.values()].flatMap((t) =>
          t.omnibus
            ? [
                { ...officialsCountryScope(t.countryId), officeType: t.officeType },
                {
                  ...officialsCountryScope(t.countryId),
                  officeType:
                    t.fallbackOfficeType ?? getOfficeTypeForChamber(t.countryId, t.chamber, preset),
                },
              ]
            : [
                {
                  ...officialsCountryScope(t.countryId),
                  officeType: t.officeType,
                  ...(t.stateId ? { state: t.stateId } : {}),
                },
              ]
        ),
      },
      { projection: { countryId: 1, officeType: 1, state: 1, nppId: 1, seatsHeld: 1 } }
    )
    .sort({ _id: 1 })
    .toArray();
  if (!offices.length) return 0;
  const candidates = new Map<string, ElectedOfficial[]>();
  for (const office of offices) {
    if (!hasPartyNppSeats(office.seatsHeld)) continue;
    const country = office.countryId ?? "US";
    const region = seatKey(country, office.officeType, office.state);
    const key = constituencies.has(region) ? region : seatKey(country, office.officeType);
    const seats = candidates.get(key) ?? [];
    seats.push(office);
    candidates.set(key, seats);
  }
  const ids = offices.flatMap((office) => (office.nppId ? [office.nppId] : []));
  const countries = [...new Set(targets.map((t) => t.countryId))];
  const [npps, governments, regimes, bannedParties, nationalSponsors, regionalSponsors] =
    await Promise.all([
      nppsCollection(db)
        .find(
          { _id: { $in: ids }, retiredAt: null, isTechnocrat: { $ne: true } },
          { projection: { countryId: 1, name: 1, party: 1 } }
        )
        .toArray(),
      nationalCountries.length
        ? getGovernmentFormationsCollection(db)
            .find({ _id: { $in: nationalCountries } }, { projection: { status: 1, caretaker: 1 } })
            .toArray()
        : [],
      getCountryStateCollection(db)
        .find({ _id: { $in: countries } }, { projection: { governmentType: 1 } })
        .toArray(),
      politicalPartiesCollection(db)
        .find(
          { countryId: { $in: countries }, regimeStatus: "banned" },
          { projection: { countryId: 1, sequentialId: 1 } }
        )
        .toArray(),
      nationalCountries.length
        ? billsCollection(db)
            .find(
              { sponsorId: { $in: ids }, status: { $nin: NATIONAL_TERMINAL_STATUSES } },
              { projection: { countryId: 1, sponsorId: 1 } }
            )
            .toArray()
        : [],
      targets.some((t) => t.stateId)
        ? stateBillsCollection(db)
            .find(
              { sponsorNppId: { $in: ids }, status: { $nin: STATE_TERMINAL_STATUSES } },
              { projection: { sponsorNppId: 1 } }
            )
            .toArray()
        : [],
    ]);
  const actors = new Map(npps.map((npp) => [npp._id.toString(), npp]));
  const caretakers = new Set(
    governments.filter((g) => caretakerBlocksBill(g, "appropriations")).map((g) => g._id)
  );
  const oneParty = new Set(
    countries.filter(
      (c) =>
        (regimes.find((r) => r._id === c)?.governmentType ?? COUNTRY_CONFIGS[c].governmentType) ===
        "onePartyState"
    )
  );
  const banned = new Set(
    bannedParties
      .filter((p) => oneParty.has(p.countryId))
      .map((p) => `${p.countryId}:${p.sequentialId}`)
  );
  const busyNational = new Set(
    nationalSponsors.map((b) => `${b.countryId ?? "US"}:${b.sponsorId}`)
  );
  const busyRegional = new Set(regionalSponsors.map((b) => b.sponsorNppId?.toString()));
  const national: AnyBulkWriteOperation<Bill>[] = [];
  const regional: AnyBulkWriteOperation<StateBill>[] = [];
  const now = new Date();
  const voting = {
    votingStartedAt: now,
    votingEndsAt: new Date(now.getTime() + NPP_BILL_VOTING_DURATION_HOURS * 3_600_000),
    votingEndsOnTurn: turn + NPP_BILL_VOTING_DURATION_HOURS,
  };
  const filings: {
    target: BaselineBillTarget;
    seat: ElectedOfficial;
    actor: (typeof npps)[number];
  }[] = [];
  for (const target of targets) {
    const { countryId, stateId, officeType, omnibus } = target;
    if (!stateId && caretakers.has(countryId)) continue;
    const fallbackOffice =
      target.fallbackOfficeType ?? getOfficeTypeForChamber(countryId, target.chamber, preset);
    const seats = omnibus
      ? [
          ...(candidates.get(seatKey(countryId, officeType)) ?? []),
          ...(fallbackOffice !== officeType
            ? (candidates.get(seatKey(countryId, fallbackOffice)) ?? [])
            : []),
        ]
      : (candidates.get(seatKey(countryId, officeType, stateId)) ?? []);
    const seat = seats.find((s) => {
      const id = s.nppId?.toString();
      const actor = id ? actors.get(id) : undefined;
      return (
        actor &&
        (actor.countryId ?? "US") === countryId &&
        !banned.has(`${countryId}:${actor.party}`) &&
        (target.packageId ||
          target.omnibus ||
          !(stateId ? busyRegional.has(id) : busyNational.has(`${countryId}:${id}`)))
      );
    });
    if (!seat?.nppId) continue;
    const actor = actors.get(seat.nppId.toString())!;
    filings.push({ target, seat, actor });
    if (stateId) busyRegional.add(actor._id.toString());
  }
  if (!filings.length) return 0;
  const budgetKey = (t: BaselineBillTarget) => JSON.stringify([t.countryId, t.stateId ?? null]);
  const budgets = [...new Map(filings.map(({ target }) => [budgetKey(target), target])).values()];
  const statements = await loadSupplyStatements(
    db,
    budgets.map(({ countryId, stateId }) => ({ scope: { countryId, stateId }, turn }))
  );
  const byBudget = new Map(budgets.map((t, i) => [budgetKey(t), statements[i]]));
  for (const { target, seat, actor } of filings) {
    const { countryId, stateId, chamber, periodStart, packageId, omnibus } = target;
    const statement = byBudget.get(budgetKey(target));
    if (!statement) throw new Error("Incomplete NPP funding statement batch");
    const profile = omnibus
      ? resolveNationalBudgetProfile(countryId, getCountryConfig(countryId, preset))
      : null;
    const durationYears = omnibus
      ? (target.durationYears ?? profile?.durationYears ?? OMNIBUS_YEARS)
      : undefined;
    const supplyPlan = omnibus
      ? {
          kind: "omnibus" as const,
          durationYears,
          escalation: { mode: "none" as const },
          periodStart,
          lines: [],
        }
      : {
          kind: "annual" as const,
          periodStart,
          lines: [],
          ...(packageId && { packageId }),
        };
    const projectedStatement = projectSupplyStatement(statement, supplyPlan);
    // The identity must survive turn retries, changes of sponsor and a veto.
    const identity = JSON.stringify([
      "baseline-supply",
      countryId,
      stateId ?? null,
      periodStart,
      ...(omnibus ? ["omnibus"] : packageId ? [packageId] : []),
    ]);
    const _id = new ObjectId(createHash("sha256").update(identity).digest("hex").slice(0, 24));
    const common = {
      _id,
      countryId,
      title:
        omnibus && profile
          ? nationalOmnibusBillTitle(profile, "omnibus", periodStart, projectedStatement.fiscalYear)
          : packageId
            ? usAppropriationBillTitle(packageId, "annual", periodStart)
            : `Annual appropriations for turn ${periodStart}`,
      summary:
        omnibus && profile
          ? nationalOmnibusBillSummary(profile, "omnibus", periodStart)
          : `Renew existing program funding for the fiscal year beginning on turn ${periodStart}.`,
      category: "appropriations",
      supplyPlan,
      supplyStatement: projectedStatement,
      provisions: [],
      sponsorName: actor.name,
      sponsorParty: actor.party,
      votesFor: 0,
      votesAgainst: 0,
      votesAbstain: 0,
      votes: {},
      proposedAt: now,
      createdAt: now,
      updatedAt: now,
    };
    // The floor has no human members to notify. Executive notices are issued by the ordinary bill lifecycle.
    if (stateId) {
      const bill: StateBill = {
        ...common,
        ...voting,
        stateId,
        sponsorId: null,
        sponsorNppId: actor._id,
        nppId: actor._id,
        isNPP: true,
        status: "active",
        votesFor: seat.seatsHeld ?? 1,
        votes: { [`npp_${actor._id}`]: "for" },
      };
      regional.push({
        updateOne: { filter: { _id }, update: { $setOnInsert: bill }, upsert: true },
      });
    } else {
      const bill: Bill = {
        ...common,
        stateId: getNationalDocId(countryId) ?? `${countryId.toLowerCase()}_national`,
        originChamber: chamber,
        currentChamber: chamber,
        sponsorId: actor._id,
        ...(!omnibus ? { nppSponsored: true } : {}),
        ...(isUsFloorLeadershipCountry(countryId) && !omnibus
          ? { status: "proposed", floorLeadershipGate: true }
          : { status: "active", ...voting }),
      };
      national.push({
        updateOne: { filter: { _id }, update: { $setOnInsert: bill }, upsert: true },
      });
    }
  }
  const [countryBills, stateBills] = await Promise.all([
    fileNationalBaselines(db, national),
    regional.length ? stateBillsCollection(db).bulkWrite(regional) : undefined,
  ]);
  return countryBills + (stateBills?.upsertedCount ?? 0);
}
