import Link from "next/link";
import type { EndorsementRow } from "./unionTypes";
import { StanceBadge } from "./UnionPanels";

export function PastStancesSection({
  historicalEndorsements,
}: {
  historicalEndorsements: EndorsementRow[];
}) {
  if (historicalEndorsements.length === 0) return null;
  return (
    <div className="overflow-hidden rounded-xl border border-card-border bg-card">
      <div className="border-b border-card-border bg-card-elevated px-4 py-3">
        <h3 className="text-body-lg font-semibold text-muted">Past stances</h3>
      </div>
      <ul className="divide-y divide-card-border">
        {historicalEndorsements.map((endorsement) => (
          <li key={endorsement.billId} className="flex items-center gap-3 px-4 py-3 text-body">
            <StanceBadge stance={endorsement.stance} />
            <Link
              href={`/congress/bills/${endorsement.billId}`}
              className="text-foreground hover:text-primary hover:underline"
            >
              {endorsement.billTitle}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
