import Link from "next/link";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import type { DiplomacyHubSnapshot } from "@/lib/diplomacy/queries/loadDiplomacyHub";

export function KpiCell({
  label,
  value,
  tone = "default",
}: {
  label: string;
  value: string;
  tone?: "default" | "success" | "warning" | "error";
}) {
  const toneClass =
    tone === "error"
      ? "text-error"
      : tone === "warning"
        ? "text-warning"
        : tone === "success"
          ? "text-success"
          : "text-foreground";
  return (
    <div className="bg-card px-4 py-2.5">
      <div className="text-body-sm font-medium text-muted">{label}</div>
      <div className={`font-mono text-body-lg font-bold tabular-nums ${toneClass}`}>{value}</div>
    </div>
  );
}

export function OrgsBallotsAndWire({
  pendingBallots,
  wire,
}: {
  pendingBallots: DiplomacyHubSnapshot["pendingBallots"];
  wire: DiplomacyHubSnapshot["wire"];
}) {
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card
        title="Pending organization ballots"
        action={
          <Link
            href="/world/international-organizations"
            className="text-body-sm text-primary hover:underline"
          >
            All orgs →
          </Link>
        }
      >
        {pendingBallots.length === 0 ? (
          <EmptyState
            title="No pending ballots"
            description="International organizations currently have no open votes."
          />
        ) : (
          <div className="space-y-2">
            {pendingBallots.map((b) => (
              <Link
                key={b.id}
                href={`/world/international-organizations/${b.organizationId}/overview`}
                className="flex items-center justify-between rounded-lg border border-card-border bg-card-muted px-3 py-2.5 hover:border-primary/40"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <Badge color="info">{b.organizationId}</Badge>
                    <span className="truncate font-medium text-foreground">{b.title}</span>
                  </div>
                  <div className="mt-0.5 text-body-sm text-muted">
                    {b.kind} · {b.voteCount} votes
                    {b.closesOnTurn !== null ? ` · closes turn ${b.closesOnTurn}` : ""}
                  </div>
                </div>
                <span className="text-muted">→</span>
              </Link>
            ))}
          </div>
        )}
      </Card>
      <Card title="Diplomatic wire">
        {wire.length === 0 ? (
          <EmptyState
            title="No diplomatic bulletins"
            description="Official statements, embargoes, and conflict updates will appear here."
          />
        ) : (
          <div className="space-y-3">
            {wire.map((item) => (
              <div
                key={item.id}
                className="border-b border-card-border pb-3 last:border-b-0 last:pb-0"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-foreground">{item.title}</span>
                  <Badge color="default">{item.category}</Badge>
                </div>
                <p className="mt-1 text-body-sm text-muted">{item.excerpt}</p>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
