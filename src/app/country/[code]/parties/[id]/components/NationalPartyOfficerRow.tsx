import { OfficeholderPortrait } from "@/components/OfficeholderPortrait";
import { PARTY_SECTION_HEADING_CLASS } from "@/components/party/partyPageStyles";
import { getPositionLabels, POSITION_DESC } from "./helpers";
import type { PartyData } from "../../../../../../lib/parties/dto/partyView";

// Chair first: the cards look alike, so a centred chair read as out of order,
// and on a phone it stacked second.
const officerOrder = ["chair", "viceChair", "treasurer"] as const;

export function NationalPartyOfficerRow({ party }: { party: PartyData }) {
  const labels = getPositionLabels(party.countryId, party.leadershipTitles);

  return (
    <section aria-labelledby="leadership-title" className="min-w-0">
      <h2 id="leadership-title" className={`mb-4 ${PARTY_SECTION_HEADING_CLASS}`}>
        National leadership
      </h2>
      {party.interimChair && (
        <p className="mb-3 text-body-sm text-muted">
          {party.interimChair.name} serves as interim chair until the scheduled chair election.
        </p>
      )}
      {party.caretakerChair && !party.chair && (
        <p className="mb-3 text-body-sm text-muted">
          {party.caretakerChair.name} serves as caretaker chair while the chair seat is vacant.
        </p>
      )}
      <ul role="list" className="grid gap-3 sm:grid-cols-3">
        {officerOrder.map((office) => {
          const officer = party[office];
          return (
            <li
              key={office}
              className={`min-w-0 rounded-xl border bg-card p-4 shadow-card ${
                officer ? "border-card-border" : "border-dashed border-card-border bg-card-muted/20"
              }`}
            >
              <OfficeholderPortrait
                role={
                  office === "chair" && officer && party.interimChair?.id === officer.id
                    ? `${labels[office]} (interim)`
                    : labels[office]
                }
                holder={
                  officer && {
                    ...officer,
                    href: `/character/${officer.sequentialId ?? officer.id}`,
                  }
                }
              />
              <p className="mt-2 text-center text-body-sm leading-relaxed text-muted">
                {POSITION_DESC[office]}
              </p>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
