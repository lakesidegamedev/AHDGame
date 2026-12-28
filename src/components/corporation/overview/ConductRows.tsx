import type { LicenceActionView } from "@/lib/corporations/corporateEthics";
import type { EthicsScore, EthicsTier } from "@/lib/corporations/rules/ethicsRanking";
import { KVRow } from "../dense/DenseKit";

const TIER_LABEL: Record<EthicsTier, string> = {
  exemplary: "Exemplary",
  sound: "Sound",
  questionable: "Questionable",
  predatory: "Predatory",
};

const ACTION_LABEL = {
  restrict: "No new sites",
  suspend: "Licence suspended",
  revoke: "Licence revoked",
} as const;

/** Public conduct score with its reasons, and every live order against the company's licence. */
export function ConductRows({
  conduct,
  licenceActions = [],
}: {
  conduct?: EthicsScore;
  licenceActions?: LicenceActionView[];
}) {
  if (!conduct) return null;
  return (
    <>
      <KVRow
        label="Conduct"
        title="Starts at 75 and moves with the public record. Governments pay more infamy for banning a well-run company."
        value={`${conduct.score} of 100`}
        hint={TIER_LABEL[conduct.tier]}
      />
      {conduct.factors.map((factor) => (
        <KVRow
          key={factor.label}
          label={factor.label}
          value={
            <span className={factor.points < 0 ? "text-error" : "text-success"}>
              {factor.points > 0 ? `+${factor.points}` : factor.points}
            </span>
          }
        />
      ))}
      {licenceActions.map((order) => (
        <KVRow
          key={`${order.hostName}:${order.action}:${order.expiresTurn ?? ""}`}
          mono={false}
          label={order.hostName}
          value={`${ACTION_LABEL[order.action]}, ${order.industries?.join(", ") ?? "every industry"}`}
          hint={order.expiresTurn == null ? "until lifted" : `until turn ${order.expiresTurn}`}
        />
      ))}
    </>
  );
}
