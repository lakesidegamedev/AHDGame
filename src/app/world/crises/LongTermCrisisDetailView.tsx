import Link from "next/link";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import type { LongTermCrisisSummary } from "@/lib/crises/queries/loadLongTermCrises";

export default function LongTermCrisisDetailView({
  crisis,
  currentTurn,
  currentYear,
}: {
  crisis: LongTermCrisisSummary;
  currentTurn: number;
  currentYear: number;
}) {
  return (
    <div className="min-h-screen bg-background pb-20">
      <div className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
        <header className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
          <div className="max-w-3xl">
            <div className="text-body-sm text-muted">
              <Link href="/world/crises" className="hover:text-foreground">
                Crises
              </Link>{" "}
              / {crisis.shortTitle}
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-3">
              <h1 className="text-display font-bold tracking-tight text-foreground">
                {crisis.title}
              </h1>
              <Badge color={crisis.riskTone}>{crisis.statusLabel}</Badge>
            </div>
            <p className="mt-1.5 text-body text-muted">{crisis.summary}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link href="/world/diplomacy">
              <Button variant="secondary" size="sm">
                Diplomacy &amp; War Hub
              </Button>
            </Link>
            <Link href="/world/international-organizations">
              <Button size="sm">Propose org policy</Button>
            </Link>
          </div>
        </header>

        <div className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-card-border bg-card-border sm:grid-cols-4">
          <div className="bg-card px-4 py-3">
            <div className="text-body-sm text-muted">{crisis.headlineMetricLabel}</div>
            <div className="font-mono text-body-lg font-bold tabular-nums text-foreground">
              {crisis.headlineMetricValue}
            </div>
          </div>
          <div className="bg-card px-4 py-3">
            <div className="text-body-sm text-muted">Active org policies</div>
            <div className="font-mono text-body-lg font-bold tabular-nums text-foreground">
              {crisis.activeResolutions}
            </div>
          </div>
          <div className="bg-card px-4 py-3">
            <div className="text-body-sm text-muted">Key multilateral forums</div>
            <div className="font-mono text-body-lg font-bold text-foreground">
              {crisis.activeOrgs.length}
            </div>
          </div>
          <div className="bg-card px-4 py-3">
            <div className="text-body-sm text-muted">World clock</div>
            <div className="font-mono text-body-lg font-bold tabular-nums text-foreground">
              Turn {currentTurn} ({currentYear})
            </div>
          </div>
        </div>

        <div className="grid gap-4 md:grid-cols-3">
          <Card title="Why wars spark">
            <p className="text-body-sm text-foreground">{crisis.warIncentive}</p>
          </Card>
          <Card title="Why nations embargo">
            <p className="text-body-sm text-foreground">{crisis.embargoIncentive}</p>
          </Card>
          <Card title="Why orgs matter">
            <p className="text-body-sm text-foreground">{crisis.cooperationIncentive}</p>
          </Card>
        </div>

        <div className="grid gap-6 lg:grid-cols-3">
          <div className="lg:col-span-2">
            <Card title="Country exposure & pact membership" padding="none">
              <div className="overflow-x-auto">
                <table className="w-full min-w-[560px] text-left text-body-sm">
                  <thead className="border-b border-card-border bg-card-muted text-muted">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">Country</th>
                      <th className="px-4 py-2.5 font-medium">Exposure</th>
                      <th className="px-4 py-2.5 font-medium">Standing</th>
                      <th className="px-4 py-2.5 font-medium">Forums</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-card-border">
                    {crisis.countryStatus.map((row) => (
                      <tr key={row.countryId} className="hover:bg-card-elevated/40">
                        <td className="px-4 py-2.5 font-medium text-foreground">
                          <Link
                            href={`/country/${row.countryId.toLowerCase()}`}
                            className="hover:text-primary"
                          >
                            {row.countryName} ({row.countryId})
                          </Link>
                        </td>
                        <td className="px-4 py-2.5">
                          <Badge
                            color={
                              row.exposure === "High"
                                ? "error"
                                : row.exposure === "Elevated"
                                  ? "warning"
                                  : "default"
                            }
                          >
                            {row.exposure}
                          </Badge>
                        </td>
                        <td className="px-4 py-2.5">
                          <Badge color={row.inPact ? "success" : "warning"}>
                            {row.inPact ? "Member" : "Non-signatory"}
                          </Badge>
                        </td>
                        <td className="px-4 py-2.5 text-muted">
                          {row.orgs.length > 0 ? row.orgs.join(", ") : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          </div>

          <div className="space-y-4">
            <Card title="Multilateral forums">
              <div className="flex flex-wrap gap-2">
                {crisis.activeOrgs.map((orgId) => (
                  <Link
                    key={orgId}
                    href={`/world/international-organizations/${orgId}/overview`}
                    className="rounded-lg border border-card-border bg-card-muted px-3 py-1.5 text-body-sm font-medium text-foreground hover:border-primary/40 hover:text-primary"
                  >
                    {orgId.replace(/_/g, " ")} →
                  </Link>
                ))}
              </div>
            </Card>

            <Card title="Active org resolutions & mandates">
              {crisis.activePolicies.length === 0 ? (
                <EmptyState
                  title="No active resolutions yet"
                  description="Propose a directive, sanction, or mandate in one of the linked forums."
                />
              ) : (
                <div className="space-y-2">
                  {crisis.activePolicies.map((p) => (
                    <div
                      key={p.id}
                      className="rounded-lg border border-card-border bg-card-muted px-3 py-2 text-body-sm"
                    >
                      <div className="font-medium text-foreground">{p.title}</div>
                      <div className="text-muted">
                        {p.organizationId} · {p.kind}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </Card>
          </div>
        </div>
      </div>
    </div>
  );
}
