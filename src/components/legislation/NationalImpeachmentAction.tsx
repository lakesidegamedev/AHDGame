import { getAuthUserWithCharacter } from "@/lib/auth";
import { getDb } from "@/lib/mongodb";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { getExecutiveOfficialFilter } from "@/lib/elections/executiveOfficeFilters";
import ImpeachmentPanel from "@/app/whitehouse/ImpeachmentPanel";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { cabinetNominationsCollection } from "@/lib/db/repositories/cabinetNominations";
import { cabinetMembersCollection } from "@/lib/db/repositories/cabinetMembers";
import { getCabinetPositions } from "@/lib/constants/cabinetMechanics";

export async function NationalImpeachmentAction({ countryId }: { countryId: CountryId }) {
  if (COUNTRY_CONFIGS[countryId]?.governmentType !== "presidential") return null;
  const auth = await getAuthUserWithCharacter();
  if (!auth?.character) return null;
  const db = await getDb();
  const president = await electedOfficialsCollection(db).findOne(
    getExecutiveOfficialFilter(countryId, "president")
  );
  const vp =
    countryId === COUNTRY_CONFIGS.US.id
      ? await electedOfficialsCollection(db).findOne(
          getExecutiveOfficialFilter(countryId, "vicePresident")
        )
      : null;
  const cabinet =
    countryId === COUNTRY_CONFIGS.US.id
      ? await cabinetMembersCollection(db)
          .find({
            countryId,
            acting: { $ne: true },
          })
          .toArray()
      : [];
  const nppIds = cabinet.flatMap((m) => (m.isNPP && m.nppId ? [m.nppId] : []));
  const confirmations = nppIds.length
    ? await cabinetNominationsCollection(db)
        .find({
          countryId: "US",
          status: "confirmed",
          nomineeMode: "npp",
          nomineeNppId: { $in: nppIds },
        })
        .toArray()
    : [];
  const ids = [
    president?.characterId,
    vp?.characterId,
    ...cabinet.map((m) => m.characterId),
  ].filter((id) => id != null);
  const chars = await charactersCollection(db)
    .find({ _id: { $in: ids } }, { projection: { name: 1 } })
    .toArray();
  const name = (id: (typeof ids)[number]) => chars.find((c) => c._id.equals(id))?.name;
  const positions = getCabinetPositions(countryId);
  return (
    <div className="mx-auto max-w-7xl space-y-3 px-4 pt-6 sm:px-8">
      {president?.characterId && name(president.characterId) && (
        <ImpeachmentPanel
          countryId={countryId}
          targetCharacterId={president.characterId.toString()}
          targetName={name(president.characterId)}
          isViewerTarget={auth.character._id.equals(president.characterId)}
        />
      )}
      {vp?.characterId && name(vp.characterId) && (
        <ImpeachmentPanel
          countryId={countryId}
          office="vicePresident"
          targetCharacterId={vp.characterId.toString()}
          targetName={`Vice President ${name(vp.characterId)}`}
          isViewerTarget={auth.character._id.equals(vp.characterId)}
        />
      )}
      {cabinet.map((m) => {
        const npp =
          m.isNPP === true &&
          m.characterId == null &&
          m.nppId &&
          m.confirmedAt instanceof Date &&
          confirmations.some(
            (n) =>
              n.nomineeNppId?.equals(m.nppId) &&
              n.positionId === m.positionId &&
              n.confirmedAt?.getTime() === m.confirmedAt?.getTime()
          );
        const player = m.isNPP !== true && m.characterId && name(m.characterId);
        if (!npp && !player) return null;
        return (
          <ImpeachmentPanel
            key={m._id.toString()}
            countryId={countryId}
            office="cabinet"
            targetCabinetMemberId={m._id.toString()}
            targetCharacterId={player && m.characterId ? m.characterId.toString() : undefined}
            targetNppId={npp ? m.nppId!.toString() : undefined}
            targetName={`${positions.find((p) => p.id === m.positionId)?.name ?? m.positionId}: ${npp ? m.characterName : player}`}
            isViewerTarget={!!m.characterId && auth.character!._id.equals(m.characterId)}
          />
        );
      })}
    </div>
  );
}
