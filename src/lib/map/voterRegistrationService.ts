import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countriesCore";
import { statesCollection } from "@/lib/db/repositories/states";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { stateRegistrationPoolCollection } from "@/lib/db/repositories/stateRegistrationPool";

export interface MapVoterRegistration {
  leadingParty: string | null;
  leadingPartyName: string | null;
  leadColor: string | null;
  share: number | null;
  tooltip: string[];
}
const recorded = (n: unknown): n is number =>
  typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 100;
const pct = (n: number) => `${n.toFixed(1)}%`;

export async function computeVoterRegistrationMap(
  db: Db,
  countryId: CountryId
): Promise<Record<string, MapVoterRegistration>> {
  const [states, parties, orgs, pools] = await Promise.all([
    statesCollection(db)
      .find({ countryId }, { projection: { _id: 1 } })
      .toArray(),
    politicalPartiesCollection(db)
      .find({ countryId }, { projection: { sequentialId: 1, name: 1, color: 1 } })
      .toArray(),
    statePartyOrgCollection(db)
      .find({ countryId }, { projection: { stateId: 1, partyId: 1, registration: 1 } })
      .toArray(),
    stateRegistrationPoolCollection(db)
      .find({ countryId }, { projection: { stateId: 1, independent: 1, unregistered: 1 } })
      .toArray(),
  ]);
  const owned = new Set(states.map((state) => state._id));
  const partyById = new Map(parties.map((party) => [String(party.sequentialId), party]));
  const byState = new Map<string, typeof orgs>();
  for (const org of orgs) {
    if (!owned.has(org.stateId) || !partyById.has(org.partyId) || !recorded(org.registration))
      continue;
    const list = byState.get(org.stateId) ?? [];
    list.push(org);
    byState.set(org.stateId, list);
  }
  const poolByState = new Map(pools.filter((p) => owned.has(p.stateId)).map((p) => [p.stateId, p]));
  const result: Record<string, MapVoterRegistration> = {};
  for (const stateId of owned) {
    const entries = (byState.get(stateId) ?? []).sort(
      (a, b) => b.registration! - a.registration! || a.partyId.localeCompare(b.partyId)
    );
    const pool = poolByState.get(stateId);
    if (!entries.length && !pool) continue;
    const top = entries[0];
    const leader = top && top.registration! > 0 ? partyById.get(top.partyId) : undefined;
    const tooltip = entries.map(
      (entry) => `${partyById.get(entry.partyId)!.name}: ${pct(entry.registration!)}`
    );
    if (!entries.length) tooltip.push("No party registration recorded");
    if (pool)
      tooltip.push(
        `Independent: ${recorded(pool.independent) ? pct(pool.independent) : "not recorded"}`
      );
    if (pool)
      tooltip.push(
        `Unregistered: ${recorded(pool.unregistered) ? pct(pool.unregistered) : "not recorded"}`
      );
    if (!pool) tooltip.push("Independent and unregistered: not recorded");
    result[stateId] = {
      leadingParty: leader ? top.partyId : null,
      leadingPartyName: leader?.name ?? null,
      leadColor: leader?.color ?? null,
      share: leader ? top.registration! : null,
      tooltip,
    };
  }
  return result;
}
