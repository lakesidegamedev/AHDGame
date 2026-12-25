import { redirect, notFound } from "next/navigation";
import Link from "next/link";
import { ObjectId } from "mongodb";
import { getAuthUserWithCharacter } from "@/lib/auth";
import { getDb } from "@/lib/mongodb";
import { getGameClock } from "@/lib/time/gameClock.server";
import { Avatar } from "@/components/Avatar";
import { CountryFlag } from "@/components/CountryFlag";
import { Badge } from "@/components/ui";
import { resolveCharacterAvatarUrl } from "@/lib/character/avatarUrl";
import { PlatformSliders } from "@/components/charters/PlatformSliders";
import { CharterActions } from "@/components/charters/CharterActions";
import { FounderSlotReplace } from "@/components/charters/FounderSlotReplace";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { PartyCharter, PartyCharterStatus } from "@/lib/db/types/partyCharter";

import { resolveCountryIdentity } from "@/lib/country/countryIdentity";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { partyChartersCollection } from "@/lib/db/repositories/partyCharters";

const STATUS_VARIANT: Record<PartyCharterStatus, "default" | "warning" | "success" | "error"> = {
  draft: "default",
  "pending-signatures": "warning",
  ratified: "success",
  "founder-replacement": "warning",
  rejected: "error",
  expired: "error",
  migrated: "success",
  "migrated-incomplete": "warning",
};

interface PageParams {
  params: Promise<{ id: string }>;
}

export const dynamic = "force-dynamic";

export default async function CharterDetailPage({ params }: PageParams) {
  const { id } = await params;
  if (!ObjectId.isValid(id)) notFound();

  const user = await getAuthUserWithCharacter();
  if (!user) redirect(`/login?returnUrl=/charters/${id}`);

  const db = await getDb();
  const charter = await partyChartersCollection(db).findOne({ _id: new ObjectId(id) });
  if (!charter) notFound();

  const clock = await getGameClock();

  // Everything below depends only on `charter`, so the display-name lookup,
  // the ratified-party lookup and the country identity resolve together
  // instead of in three consecutive round trips.
  const [founderCharacters, ratifiedParty, countryIdentity] = await Promise.all([
    charactersCollection(db)
      .find({ _id: { $in: charter.foundersCharacterIds } })
      .project<{
        _id: ObjectId;
        name: string;
        sequentialId?: number | null;
        avatarUrl?: string | null;
        profilePicture?: string | null;
        userId: ObjectId | null | undefined;
      }>({
        name: 1,
        sequentialId: 1,
        avatarUrl: 1,
        profilePicture: 1,
        userId: 1,
      })
      .toArray(),
    charter.status === "ratified" && charter.partyId
      ? politicalPartiesCollection(db).findOne({
          countryId: charter.countryId,
          sequentialId: Number(charter.partyId),
        })
      : Promise.resolve(null),
    resolveCountryIdentity(db, charter.countryId),
  ]);
  const characterById = new Map(
    founderCharacters.map((c) => [
      c._id.toString(),
      {
        name: c.name,
        sequentialId: c.sequentialId ?? null,
        avatarUrl: resolveCharacterAvatarUrl({
          _id: c._id,
          profilePicture: c.profilePicture ?? null,
          avatarUrl: c.avatarUrl ?? null,
        }),
        userId: c.userId ?? null,
      },
    ])
  );

  // The viewer's "my signatures" surface includes any slot owned by the
  // session user — multi-character users may hold multiple slots, so we
  // treat sign/reject as "owned by me" not "matches my active character".
  const userObjectId = new ObjectId(user.userId);
  const myCharacterIds = new Set(
    founderCharacters
      .filter((c) => c.userId && c.userId.equals(userObjectId))
      .map((c) => c._id.toString())
  );
  const myActiveCharacterId = user.character?._id.toString() ?? null;
  const myActiveSig = myActiveCharacterId
    ? charter.signatures.find((s) => s.characterId.toString() === myActiveCharacterId)
    : undefined;
  const myActiveIsFounder = myActiveCharacterId !== null && myCharacterIds.has(myActiveCharacterId);
  const canAct = myActiveIsFounder && charter.status === "pending-signatures";
  // #287 — any founder-owner may swap an inactive UNSIGNED founder for a
  // replacement while the charter is still gathering signatures.
  const viewerIsFounderOwner = myCharacterIds.size > 0 && charter.status === "pending-signatures";
  const signedCount = charter.signatures.filter((s) => s.signedAt).length;
  const requiredCount = charter.foundersCharacterIds.length;

  // Phase 4: surface the banned-at-creation state for one-party-state
  // ratifications. Charter status `ratified` + party doc carrying
  // `regimeStatus: "banned"` means the player's new party is inert by
  // default and they need to know what that means.
  const isBannedAtCreation = ratifiedParty?.regimeStatus === "banned";
  const { name: countryName } = countryIdentity;

  return (
    <div className="mx-auto max-w-3xl px-4 py-8">
      <div className="mb-6">
        <Link href="/charters" className="text-body-sm text-muted hover:underline">
          ← All charters
        </Link>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <h1 className="text-heading font-bold">
            {charter.proposedName}{" "}
            <span className="font-normal text-muted">({charter.proposedAbbr})</span>
          </h1>
          <Badge variant="solid" color={STATUS_VARIANT[charter.status]}>
            {charter.status}
          </Badge>
        </div>
        <p className="mt-1 flex flex-wrap items-center gap-1.5 text-body-sm text-muted">
          {/* wall-clock by design: charter.createdAt is an immutable history timestamp */}
          <CountryFlag country={charter.countryId} size="sm" />
          <span>{countryName}</span>
          <span>· created {charter.createdAt.toLocaleString()}</span>
          {charter.expiresAt
            ? ` · expires ${clock.formatAbsoluteDeadline(
                // Project from the turn so the displayed deadline stays put across
                // pauses (drift-immune); fall back to the stored Date for legacy docs.
                (typeof charter.expiresOnTurn === "number"
                  ? clock.projectTurnToDate(charter.expiresOnTurn)
                  : null) ?? charter.expiresAt
              )}`
            : ""}
          {charter.partyId ? ` · party #${charter.partyId}` : ""}
        </p>
      </div>

      {isBannedAtCreation && (
        <section className="mb-6 rounded-xl border border-error/40 bg-error/10 p-5 shadow-card">
          <h2 className="mb-2 text-body font-bold text-error">
            Party created — but banned in {countryName}
          </h2>
          <p className="mb-3 text-body text-foreground">
            <strong>{charter.proposedName}</strong> was successfully ratified, but {countryName} is
            a one-party state. New parties are automatically banned at creation by the regime.
          </p>
          <p className="mb-2 text-body-sm font-semibold uppercase tracking-wide text-error">
            What this means
          </p>
          <ul className="mb-3 list-disc space-y-1 pl-5 text-body text-foreground">
            <li>Your party cannot field election candidates.</li>
            <li>Members of your party cannot propose or vote on legislation.</li>
            <li>The party cannot accept donations or hold cabinet positions.</li>
            <li>Members holding seats lost them when the ban was recorded.</li>
          </ul>
          <p className="text-body text-foreground">
            <strong>What to do:</strong> Reach out to a game administrator if you believe your party
            should be approved by the regime. Once promoted to <em>Approved</em>, the party regains
            full legislative participation (but still cannot form government — only the ruling party
            can).
          </p>
        </section>
      )}

      <section className="mb-6 rounded-lg border border-card-border bg-card p-5">
        <h2 className="mb-4 text-body font-semibold">Platform</h2>
        <PlatformSliders value={charter.platform} readOnly />
      </section>

      <section className="mb-6 rounded-lg border border-card-border bg-card p-5">
        <div className="mb-3 flex items-baseline justify-between">
          <h2 className="text-body font-semibold">
            Founders ({signedCount}/{requiredCount} signed)
          </h2>
          {charter.pendingFounderSlots > 0 && (
            <Badge variant="solid" color="warning">
              {charter.pendingFounderSlots} pending slot
              {charter.pendingFounderSlots === 1 ? "" : "s"}
            </Badge>
          )}
        </div>
        <p className="mb-3 text-body-sm text-muted">
          On ratification the founder (Founder 1) becomes the party&apos;s first{" "}
          <strong>chair</strong>, so the party can set its color and logo right away. Vice chair and
          treasurer start vacant and are decided by leadership elections that open immediately on
          the shared election cycle.
        </p>
        <ul className="space-y-2">
          {charter.foundersCharacterIds.map((cid, index) => {
            const sig = charter.signatures.find((s) => s.characterId.equals(cid));
            const meta = characterById.get(cid.toString());
            const characterName =
              meta?.name ?? (sig?.rejectedAt ? "[Founder removed]" : "[Deleted founder]");
            const isMine = myCharacterIds.has(cid.toString());
            const status: { label: string; color: "success" | "error" | "default" } = sig?.signedAt
              ? { label: "signed", color: "success" }
              : sig?.rejectedAt
                ? { label: "rejected", color: "error" }
                : { label: "awaiting", color: "default" };
            const role = `Founder ${index + 1}`;
            // Slot 0 is the anchor founder and party geography — never swappable.
            const canReplaceSlot =
              viewerIsFounderOwner && index > 0 && !sig?.signedAt && meta !== undefined;
            return (
              <li
                key={cid.toString()}
                className="flex flex-col gap-2 rounded-md border border-card-border bg-background/50 px-3 py-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-2.5">
                    <span className="shrink-0 text-body-sm font-medium text-muted">{role}</span>
                    {meta ? (
                      <Link
                        href={`/character/${meta.sequentialId ?? cid.toString()}`}
                        className="inline-flex min-w-0 items-center gap-2 font-medium text-foreground transition-colors hover:text-primary"
                      >
                        <Avatar url={meta.avatarUrl} name={characterName} size="h-6 w-6" />
                        <span className="truncate">{characterName}</span>
                      </Link>
                    ) : (
                      <span className="truncate font-medium">{characterName}</span>
                    )}
                    {isMine && (
                      <span className="shrink-0 text-body-sm font-medium text-primary">yours</span>
                    )}
                  </span>
                  <Badge color={status.color}>{status.label}</Badge>
                </div>
                {canReplaceSlot && (
                  <FounderSlotReplace
                    charterId={charter._id.toString()}
                    outgoingCharacterId={cid.toString()}
                    countryId={charter.countryId}
                  />
                )}
              </li>
            );
          })}
        </ul>
      </section>

      {canAct && (
        <section className="rounded-lg border border-card-border bg-card p-5">
          <h2 className="mb-3 text-body font-semibold">Your decision</h2>
          <CharterActions
            charterId={charter._id.toString()}
            alreadySigned={Boolean(myActiveSig?.signedAt)}
            alreadyRejected={Boolean(myActiveSig?.rejectedAt)}
            showPartySwitchWarning={Boolean(
              user.character?.party && user.character.party !== "independent"
            )}
          />
        </section>
      )}
    </div>
  );
}
