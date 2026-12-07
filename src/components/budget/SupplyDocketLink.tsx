import Link from "next/link";
import { appropriationsStartTurn } from "@/lib/appropriations/config";
import { supplyDocketUrl } from "@/lib/appropriations/docketView";

export function SupplyDocketLink({ countryId, stateId }: { countryId: string; stateId?: string }) {
  if (appropriationsStartTurn() === null) return null;
  return (
    <p className="mx-auto max-w-7xl px-4 py-2 text-body-sm">
      <Link className="text-primary-ink underline" href={supplyDocketUrl(countryId, stateId)}>
        Legislative funding docket
      </Link>
    </p>
  );
}
