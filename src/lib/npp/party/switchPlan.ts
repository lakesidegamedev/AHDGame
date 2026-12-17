import { hashToUint32 } from "@/lib/events/substrate/rng";

export interface SwitchPerson {
  id: string;
  countryId: string;
  partyId: string;
  homeState: string;
  loyalty: number;
  economic: number;
  social: number;
  lastSwitchTurn?: number;
  expelledFromParties?: readonly string[];
}
export interface SwitchParty {
  id: string;
  recordId?: string;
  countryId: string;
  economic: number;
  social: number;
}
export interface SwitchCandidate {
  person: SwitchPerson;
  destination: SwitchParty;
}

const MAX_UNAFFILIATED_JOIN_DISTANCE = 2;

/** One per country per turn, with a replay-stable 1-in-2048 individual opportunity. */
export function planPartySwitches(
  people: readonly SwitchPerson[],
  parties: readonly SwitchParty[],
  hasLocalOrganization: (countryId: string, partyId: string, stateId: string) => boolean,
  turn: number
): SwitchCandidate[] {
  const selected: SwitchCandidate[] = [];
  const countries = new Set<string>();
  const available = people
    .filter(
      (person) =>
        Number.isFinite(person.loyalty) &&
        (person.partyId === "" || person.loyalty <= 30) &&
        Number.isFinite(person.economic) &&
        Number.isFinite(person.social) &&
        (person.lastSwitchTurn === undefined || turn - person.lastSwitchTurn >= 48) &&
        hashToUint32(`${person.id}:${turn}:npp-party-switch`) % 2048 === 0
    )
    .sort((a, b) => a.id.localeCompare(b.id));
  for (const person of available) {
    if (countries.has(person.countryId)) continue;
    const origin = parties.find(
      (party) => party.countryId === person.countryId && party.id === person.partyId
    );
    if (!origin && person.partyId !== "") continue;
    const distance = (party: SwitchParty) =>
      Math.hypot(person.economic - party.economic, person.social - party.social);
    const maxDistance = origin ? distance(origin) - 1 : MAX_UNAFFILIATED_JOIN_DISTANCE;
    const destinations = parties
      .filter(
        (party) =>
          party.countryId === person.countryId &&
          party.id !== person.partyId &&
          Number.isFinite(party.economic) &&
          Number.isFinite(party.social) &&
          hasLocalOrganization(person.countryId, party.id, person.homeState) &&
          !person.expelledFromParties?.includes(party.recordId ?? party.id) &&
          distance(party) <= maxDistance
      )
      .sort((a, b) => distance(a) - distance(b) || a.id.localeCompare(b.id));
    const destination = destinations[0];
    if (!destination) continue;
    countries.add(person.countryId);
    selected.push({ person, destination });
  }
  return selected;
}
