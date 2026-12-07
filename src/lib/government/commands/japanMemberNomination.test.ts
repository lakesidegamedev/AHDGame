import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { proposePmAppointment } from "./parliamentaryGovernment";
import { getPmAppointmentCandidates } from "../queries/parliamentaryGovernment";
const flags = vi.hoisted(() => ({ eligible: false }));
vi.mock("@/lib/turn/parliamentaryGovernment", () => ({
  checkAppointmentEligibility: async () =>
    flags.eligible
      ? {
          eligible: true,
          formationType: "majority",
          coalitionId: null,
          coalitionPartyIds: null,
          qualifyingPartyIds: [1],
        }
      : { eligible: false },
  tallySeatsByParty: async () => ({ "1": 240, "2": 10 }),
  isVoteClosed: () => false,
}));
vi.mock("@/lib/time/gameTime", () => ({
  getGameTime: async () => ({ currentTurn: 50, effectiveNow: new Date(0) }),
}));
vi.mock("@/lib/countries/runtimeOffices", () => ({
  loadRuntimeCountryOffices: async (_db: unknown, country: string) => ({
    lowerOfficeType: country === "JP" ? "shugiin" : "commons",
    config: { legislature: { lowerChamber: { name: "House" } } },
  }),
}));
function fixture(country = "JP") {
  const f = createTransactionalMemoryDb(),
    filer = new ObjectId(),
    nominee = new ObjectId(),
    filerSeat = new ObjectId(),
    nomineeSeat = new ObjectId();
  f.memory.seed("governmentFormations", [
    { _id: country, status: "pending", majorityThreshold: 233 },
  ]);
  f.memory.seed("characters", [
    { _id: filer, name: "Filer", userId: new ObjectId() },
    { _id: nominee, name: "Nominee", userId: new ObjectId() },
  ]);
  f.memory.seed("electedOfficials", [
    {
      _id: filerSeat,
      characterId: filer,
      countryId: country,
      officeType: country === "JP" ? "shugiin" : "commons",
      party: "1",
    },
    {
      _id: nomineeSeat,
      characterId: nominee,
      countryId: country,
      officeType: country === "JP" ? "shugiin" : "commons",
      party: "2",
    },
  ]);
  f.memory.seed("politicalParties", [
    { countryId: country, sequentialId: 1, name: "A" },
    { countryId: country, sequentialId: 2, name: "B" },
  ]);
  return { ...f, country, filer, nominee, filerSeat, nomineeSeat };
}
beforeEach(() => {
  vi.restoreAllMocks();
  flags.eligible = false;
});
describe("Japanese member PM nominations", () => {
  it("lists cross-party seated candidates and records a per-filer bid", async () => {
    const f = fixture();
    const view = await getPmAppointmentCandidates(f.db, "JP", f.filer);
    expect(view.candidates.map((c) => c._id)).toContain(f.nominee.toString());
    await proposePmAppointment(f.db, "JP", { _id: f.filer, name: "Filer" }, f.nominee.toString());
    expect(f.memory.collection("pmAppointmentVotes").docs[0]).toMatchObject({
      nomineePartyId: "2",
      formationType: "minority",
      nominationMode: "member",
      nominatedByCharacterId: f.filer,
    });
    await expect(
      proposePmAppointment(f.db, "JP", { _id: f.filer, name: "Filer" }, f.nominee.toString())
    ).rejects.toThrow(/active appointment vote/i);
  });
  it("accepts an independent nominee without inventing party support", async () => {
    const f = fixture();
    await f.db
      .collection("electedOfficials")
      .updateOne({ _id: f.nomineeSeat }, { $unset: { party: "" } });
    await proposePmAppointment(f.db, "JP", { _id: f.filer, name: "Filer" }, f.nominee.toString());
    expect(f.memory.collection("pmAppointmentVotes").docs[0]).toMatchObject({
      nomineePartyId: "",
      formationType: "minority",
      coalitionPartyIds: null,
    });
  });
  it("allows different members of one party to file separate bids", async () => {
    const f = fixture();
    const another = new ObjectId();
    f.memory
      .collection("characters")
      .docs.push({ _id: another, name: "Other", userId: new ObjectId() });
    f.memory.collection("electedOfficials").docs.push({
      _id: new ObjectId(),
      characterId: another,
      countryId: "JP",
      officeType: "shugiin",
      party: "1",
    });
    await proposePmAppointment(f.db, "JP", { _id: f.filer, name: "Filer" }, f.nominee.toString());
    await expect(
      proposePmAppointment(f.db, "JP", { _id: another, name: "Other" }, f.nominee.toString())
    ).rejects.toThrow(/nominee already has an active member/i);
    await proposePmAppointment(f.db, "JP", { _id: another, name: "Other" }, another.toString());
    expect(f.memory.collection("pmAppointmentVotes").docs).toHaveLength(2);
  });
  it("rejects former members and foreign ordinary members", async () => {
    const f = fixture();
    await f.db
      .collection("characters")
      .updateOne({ _id: f.filer }, { $set: { party: null, currentOffice: { type: "shugiin" } } });
    await f.db.collection("electedOfficials").deleteOne({ _id: f.filerSeat });
    await expect(getPmAppointmentCandidates(f.db, "JP", f.filer)).rejects.toThrow();
    await expect(
      proposePmAppointment(f.db, "JP", { _id: f.filer, name: "Filer" }, f.nominee.toString())
    ).rejects.toThrow();
    const other = fixture("UK");
    await expect(
      proposePmAppointment(
        other.db,
        "UK",
        { _id: other.filer, name: "Filer" },
        other.nominee.toString()
      )
    ).rejects.toThrow();
  });
  it("refuses when a member loses the seat after eligibility was read", async () => {
    const f = fixture();
    const memberModule = await import("../pmMemberNomination");
    const original = memberModule.pmMemberNominationSeat;
    vi.spyOn(memberModule, "pmMemberNominationSeat").mockImplementation(async (...args) => {
      const seat = await original(...args);
      await f.db.collection("electedOfficials").deleteOne({ _id: f.filerSeat });
      return seat;
    });
    await expect(
      proposePmAppointment(f.db, "JP", { _id: f.filer, name: "Filer" }, f.nominee.toString())
    ).rejects.toThrow(/no longer holds/);
    expect(f.memory.collection("pmAppointmentVotes").docs).toHaveLength(0);
  });
  it("lets a seated qualifying chair use the member route for another party", async () => {
    const f = fixture();
    flags.eligible = true;
    await proposePmAppointment(f.db, "JP", { _id: f.filer, name: "Filer" }, f.nominee.toString());
    expect(f.memory.collection("pmAppointmentVotes").docs[0]).toMatchObject({
      nominationMode: "member",
      nomineePartyId: "2",
    });
  });
  it("does not let another party bid consume the seated filer's independent bid", async () => {
    const f = fixture();
    flags.eligible = true;
    f.memory.seed("pmAppointmentVotes", [
      {
        _id: new ObjectId(),
        countryId: "JP",
        status: "active",
        coalitionId: null,
        nomineePartyId: "1",
        nominatedByCharacterId: new ObjectId(),
      },
    ]);
    await proposePmAppointment(f.db, "JP", { _id: f.filer, name: "Filer" }, f.filer.toString());
    expect(f.memory.collection("pmAppointmentVotes").docs[1]).toMatchObject({
      nominationMode: "member",
      nomineePartyId: "1",
    });
  });
  it("refuses an ineligible nominee and keeps qualified chair party rules", async () => {
    const f = fixture();
    await f.db.collection("electedOfficials").deleteOne({ _id: f.nomineeSeat });
    await expect(
      proposePmAppointment(f.db, "JP", { _id: f.filer, name: "Filer" }, f.nominee.toString())
    ).rejects.toThrow(/elected/);
    const chair = fixture();
    flags.eligible = true;
    await proposePmAppointment(
      chair.db,
      "JP",
      { _id: chair.filer, name: "Filer" },
      chair.filer.toString()
    );
    expect(chair.memory.collection("pmAppointmentVotes").docs[0]).toMatchObject({
      nomineePartyId: "1",
      formationType: "majority",
    });
    expect(chair.memory.collection("pmAppointmentVotes").docs[0].nominationMode).toBeUndefined();
  });
});
