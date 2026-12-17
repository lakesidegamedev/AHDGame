import type { Db, Filter, ObjectId } from "mongodb";
import type { OfficeType } from "@/lib/db/types/character";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import { officialsCountryScope } from "@/lib/db/electedOfficialScope";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { usersCollection } from "@/lib/db/repositories/users";
import { withAtomicResult } from "@/lib/db/withAtomicResult";

export type LieutenantGovernorKind = "character" | "npp";
type Appointment = NonNullable<ElectedOfficial["lieutenantGovernor"]>;
type Candidate = {
  _id: ObjectId;
  name: string;
  userId?: ObjectId;
  party: string;
  homeState: string;
  countryId?: string;
  currentOffice?: OfficeType | null;
  retiredAt?: Date | null;
  isTechnocrat?: boolean;
  updatedAt?: Date;
};

function eligibleResidents(state: string, kind: LieutenantGovernorKind): Filter<Candidate> {
  return {
    homeState: state,
    $or: [{ countryId: "US" }, { countryId: { $exists: false } }],
    currentOffice: null,
    ...(kind === "npp" ? { retiredAt: null, isTechnocrat: { $ne: true } } : {}),
  };
}

function candidates(db: Db, kind: LieutenantGovernorKind) {
  return kind === "character" ? charactersCollection<Candidate>(db) : nppsCollection<Candidate>(db);
}

async function bannedNomineeUsers(db: Db, rows: readonly Pick<Candidate, "userId">[]) {
  const userIds = rows.flatMap(({ userId }) => (userId ? [userId] : []));
  if (!userIds.length) return new Set<string>();
  const banned = await usersCollection(db)
    .find({ _id: { $in: userIds }, isBanned: true }, { projection: { _id: 1 } })
    .toArray();
  return new Set(banned.map((user) => user._id.toString()));
}

export function electedGovernorFilter(state: string, actorId: ObjectId): Filter<ElectedOfficial> {
  return {
    ...officialsCountryScope("US"),
    state,
    officeType: "governor",
    characterId: actorId,
    isActing: { $ne: true },
  };
}

export async function listLieutenantGovernorCandidates(db: Db, state: string) {
  const kinds = ["character", "npp"] as const;
  const residents = await Promise.all(
    kinds.map(async (kind) => {
      const rows = await candidates(db, kind)
        .find(eligibleResidents(state, kind), { projection: { name: 1, userId: 1 } })
        .sort({ name: 1, _id: 1 })
        .toArray();
      const banned = kind === "character" ? await bannedNomineeUsers(db, rows) : new Set<string>();
      return rows
        .filter((row) => !row.userId || !banned.has(row.userId.toString()))
        .map((row) => ({ id: row._id.toString(), name: row.name, kind }));
    })
  );
  return residents.flat();
}

export async function setLieutenantGovernor(
  db: Db,
  input: {
    state: string;
    actorId: ObjectId;
    appointee: Pick<Appointment, "holderId" | "kind"> | null;
    now: Date;
  }
) {
  const filter = electedGovernorFilter(input.state, input.actorId);
  const officials = electedOfficialsCollection(db);
  const governor = await officials.findOne(filter, { projection: { _id: 1 } });
  if (!governor)
    return {
      ok: false as const,
      status: 403,
      error: "Only the elected governor can make this appointment.",
    };

  let appointment: Appointment | null = null;
  if (input.appointee) {
    const { holderId, kind } = input.appointee;
    if (kind === "character" && holderId.equals(input.actorId)) {
      return { ok: false as const, status: 400, error: "The governor cannot appoint themselves." };
    }
    const nominee = await candidates(db, kind).findOne({
      _id: holderId,
      ...eligibleResidents(input.state, kind),
    });
    if (!nominee || (kind === "character" && (await bannedNomineeUsers(db, [nominee])).size))
      return {
        ok: false as const,
        status: 409,
        error: "Choose a resident of this state who is eligible to hold the office.",
      };
    appointment = { holderId, kind, name: nominee.name, appointedAt: input.now };
  }

  const changed = await officials.updateOne(
    { ...filter, _id: governor._id },
    appointment
      ? { $set: { lieutenantGovernor: appointment, updatedAt: input.now } }
      : { $set: { updatedAt: input.now }, $unset: { lieutenantGovernor: "" } }
  );
  if (changed.matchedCount !== 1)
    return {
      ok: false as const,
      status: 409,
      error: "The governor changed. Refresh and try again.",
    };
  return { ok: true as const, name: appointment?.name ?? null };
}

/** Promote the deputy to the office's normal holder slot while the election still runs. */
export async function seatActingLieutenantGovernor(db: Db, governor: ElectedOfficial, now: Date) {
  const appointment = governor.lieutenantGovernor;
  const state = governor.state;
  if (!appointment || !state) return;

  await withAtomicResult(db, async (db) => {
    const roster = candidates(db, appointment.kind);
    const nomineeFilter = {
      _id: appointment.holderId,
      ...eligibleResidents(state, appointment.kind),
    };
    const nominee = await roster.findOne(nomineeFilter);
    if (
      !nominee ||
      (appointment.kind === "character" && (await bannedNomineeUsers(db, [nominee])).size)
    )
      return { ok: false };
    const isNPP = appointment.kind === "npp";
    const seated = await electedOfficialsCollection(db).updateOne(
      {
        _id: governor._id,
        ...officialsCountryScope("US"),
        officeType: "governor",
        state,
        characterId: null,
        nppId: null,
        "lieutenantGovernor.holderId": appointment.holderId,
        "lieutenantGovernor.kind": appointment.kind,
      },
      {
        $set: {
          countryId: "US",
          characterId: isNPP ? null : nominee._id,
          nppId: isNPP ? nominee._id : null,
          characterName: nominee.name,
          party: nominee.party,
          isNPP,
          isActing: true,
          isAppointment: true,
          ...(governor.party ? { actingGovernorPriorParty: governor.party } : {}),
          updatedAt: now,
        },
        $unset: { lieutenantGovernor: "" },
      }
    );
    if (seated.matchedCount !== 1) return { ok: false };
    const nextOffice: OfficeType = { type: "governor", state };
    const updated = await roster.updateOne(nomineeFilter, {
      $set: { currentOffice: nextOffice, updatedAt: now },
    });
    return { ok: updated.matchedCount === 1 };
  });
}
