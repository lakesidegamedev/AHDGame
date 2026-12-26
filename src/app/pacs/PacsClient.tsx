"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Avatar } from "@/components/Avatar";
import { CountryFlag } from "@/components/CountryFlag";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { PoliticalGroupLogo } from "@/components/pacs/PoliticalGroupLogo";
import {
  PAC_BTN_PRIMARY,
  PAC_BTN_SECONDARY,
  PAC_INPUT_CLASS,
  PAC_SELECT_CLASS,
  PacEntityLink,
  PacUnderlineTabs,
} from "@/components/pacs/PacUi";
import type { PacGroupCard, PacListResponse } from "@/components/pacs/types";
import { apiErrorText } from "@/lib/errors/catalog";
import {
  countryLabel,
  policyAreaLabel,
  politicalGroupKindLabel,
  recipientCategoryLabel,
} from "@/lib/pacs/labels";
import { formatPacMoney } from "@/lib/pacs/rules/view";
import { countryUrl } from "@/lib/urls";

type DirectoryFilter = "all" | "established" | "player" | "party" | "union";
type DirectorySort = "treasury" | "spent" | "donors";

function ControlSummary({ group }: { group: PacGroupCard }) {
  if (group.headHref) {
    return (
      <div className="flex min-w-0 items-center gap-2">
        <Avatar
          url={group.headAvatarUrl}
          name={group.headName ?? "Player"}
          size="h-6 w-6"
          initialClassName="text-body-sm"
          borderKey={group.headBorderKey}
          tintColor={group.headTintColor}
        />
        <div className="min-w-0">
          <Link
            href={group.headHref}
            className="block truncate font-medium text-foreground hover:text-primary hover:underline"
          >
            {group.headName ?? "Player"}
          </Link>
          <div className="truncate text-body-sm text-muted">
            {group.sponsor ? (
              <>
                Set by{" "}
                <Link
                  href={group.sponsor.href}
                  className="text-muted hover:text-primary hover:underline"
                >
                  {group.sponsor.name}
                </Link>
              </>
            ) : (
              "Elected by donors"
            )}
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="min-w-0 text-body-sm text-muted">
      <div>No leader yet</div>
      {group.sponsor ? (
        <div className="truncate text-body-sm">
          Set by{" "}
          <Link href={group.sponsor.href} className="text-muted hover:text-primary hover:underline">
            {group.sponsor.name}
          </Link>
        </div>
      ) : (
        <div className="text-body-sm">Open for donor vote</div>
      )}
    </div>
  );
}

export default function PacsClient({
  initialData = null,
}: {
  initialData?: PacListResponse | null;
}) {
  const [data, setData] = useState<PacListResponse | null>(initialData);
  const [loading, setLoading] = useState(initialData === null);
  const [error, setError] = useState<string | null>(null);

  const [showFoundForm, setShowFoundForm] = useState(false);
  const [name, setName] = useState("");
  const [policyArea, setPolicyArea] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [createStatus, setCreateStatus] = useState<{
    text: string;
    tone: "ok" | "error";
    createdId?: string;
  } | null>(null);

  const [kindFilter, setKindFilter] = useState<DirectoryFilter>("all");
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState<DirectorySort>("treasury");

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/pacs", { cache: "no-store" });
      const json = await response.json();
      if (!response.ok) {
        setError(apiErrorText(json, "Could not load political groups."));
        return;
      }
      setError(null);
      setData(json as PacListResponse);
    } catch {
      setError("Could not load political groups.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (initialData !== null) return;
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch("/api/pacs", { cache: "no-store" });
        const json = await response.json();
        if (cancelled) return;
        if (!response.ok) {
          setError(apiErrorText(json, "Could not load political groups."));
          return;
        }
        setError(null);
        setData(json as PacListResponse);
      } catch {
        if (!cancelled) setError("Could not load political groups.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [initialData]);

  async function createGroup() {
    if (busy) return;
    setBusy(true);
    setCreateStatus(null);
    try {
      const response = await fetch("/api/pacs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          policyArea: policyArea.trim(),
          description: description.trim() || undefined,
        }),
      });
      const json = await response.json();
      if (!response.ok) {
        setCreateStatus({
          text: apiErrorText(json, "Could not found the group."),
          tone: "error",
        });
        return;
      }
      setName("");
      setPolicyArea("");
      setDescription("");
      setShowFoundForm(false);
      setCreateStatus({
        text: "Group founded. You are its first member and leader.",
        tone: "ok",
        createdId: json.group?.id as string | undefined,
      });
      await load();
    } catch {
      setCreateStatus({ text: "Network error. The group was not founded.", tone: "error" });
    } finally {
      setBusy(false);
    }
  }

  const groups = useMemo(() => data?.groups ?? [], [data?.groups]);
  const countryId = data?.countryId ?? "US";

  const kindCounts = useMemo(() => {
    const counts = { all: groups.length, established: 0, player: 0, party: 0, union: 0 };
    for (const group of groups) {
      if (group.kind === "established") counts.established += 1;
      else if (group.kind === "player") counts.player += 1;
      else if (group.kind === "party") counts.party += 1;
      else if (group.kind === "union") counts.union += 1;
    }
    return counts;
  }, [groups]);

  const filteredGroups = useMemo(() => {
    const query = search.trim().toLowerCase();
    const list = groups.filter((group) => {
      if (kindFilter !== "all" && group.kind !== kindFilter) return false;
      if (!query) return true;
      return (
        group.name.toLowerCase().includes(query) ||
        policyAreaLabel(group.policyArea).toLowerCase().includes(query) ||
        (group.headName?.toLowerCase().includes(query) ?? false) ||
        (group.sponsor?.name.toLowerCase().includes(query) ?? false) ||
        (group.topRecipient?.name.toLowerCase().includes(query) ?? false)
      );
    });
    return [...list].sort((a, b) => {
      if (sortBy === "spent") {
        return (b.totalSpent ?? 0) - (a.totalSpent ?? 0) || b.treasury - a.treasury;
      }
      if (sortBy === "donors") {
        return b.donorCount - a.donorCount || b.treasury - a.treasury;
      }
      return b.treasury - a.treasury || (b.totalSpent ?? 0) - (a.totalSpent ?? 0);
    });
  }, [groups, kindFilter, search, sortBy]);

  const totalTreasury = useMemo(
    () => groups.reduce((sum, group) => sum + group.treasury, 0),
    [groups]
  );
  const totalSpent = useMemo(
    () => groups.reduce((sum, group) => sum + (group.totalSpent ?? 0), 0),
    [groups]
  );
  const restrictedCount = useMemo(
    () => groups.filter((group) => group.restricted).length,
    [groups]
  );
  const viewerGroupId = data?.viewerGroupId ?? null;
  const viewerCurrentGroup = viewerGroupId
    ? (groups.find((group) => group.id === viewerGroupId) ?? null)
    : null;

  if (loading && !data) {
    return (
      <div className="mx-auto max-w-6xl space-y-4 px-4 py-6 sm:px-6">
        <h1 className="text-heading font-semibold text-foreground">PACs and interest groups</h1>
        <p className="text-body-sm text-muted">Loading political groups...</p>
      </div>
    );
  }

  const canFound = Boolean(data?.viewerCharacterId && data.rules.enabled);

  return (
    <div className="mx-auto max-w-6xl space-y-5 px-4 py-6 sm:px-6">
      <header className="space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2 text-body-sm text-muted">
              <Link
                href={countryUrl(countryId)}
                className="inline-flex items-center gap-1.5 font-medium text-muted hover:text-primary hover:underline"
              >
                <CountryFlag country={countryId} size="sm" />
                <span>{countryLabel(countryId)}</span>
              </Link>
              <span>/</span>
              <span>Political finance</span>
            </div>
            <h1 className="text-display font-semibold tracking-tight text-foreground">
              PACs and interest groups
            </h1>
            <p className="max-w-2xl text-body-sm text-muted">
              Follow who controls each group, who funds it, and where its money goes.
            </p>
          </div>

          <div className="shrink-0">
            {canFound ? (
              <button
                type="button"
                aria-expanded={showFoundForm}
                onClick={() => setShowFoundForm((open) => !open)}
                className={showFoundForm ? PAC_BTN_SECONDARY : PAC_BTN_PRIMARY}
              >
                {showFoundForm ? "Close form" : "+ Found group"}
              </button>
            ) : !data?.viewerCharacterId && data?.rules.enabled ? (
              <Link href="/login" className={PAC_BTN_PRIMARY}>
                Sign in to found or join
              </Link>
            ) : null}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div className="rounded-xl border border-card-border bg-card px-4 py-3 shadow-card">
            <div className="text-body-sm font-medium uppercase tracking-[0.06em] text-muted">
              Active groups
            </div>
            <div className="mt-1 font-mono text-heading font-semibold tabular-nums text-foreground">
              {groups.length}
            </div>
            <div className="mt-0.5 text-body-sm text-muted">{kindCounts.player} member-founded</div>
          </div>

          <div className="rounded-xl border border-card-border bg-card px-4 py-3 shadow-card">
            <div className="text-body-sm font-medium uppercase tracking-[0.06em] text-muted">
              Treasury pool
            </div>
            <div className="mt-1 font-mono text-heading font-semibold tabular-nums text-foreground">
              {formatPacMoney(totalTreasury, countryId, { compact: true })}
            </div>
            <div className="mt-0.5 text-body-sm tabular-nums text-muted">
              {formatPacMoney(totalTreasury, countryId, { compact: true })} cash on hand
            </div>
          </div>

          <div className="rounded-xl border border-card-border bg-card px-4 py-3 shadow-card">
            <div className="text-body-sm font-medium uppercase tracking-[0.06em] text-muted">
              Disclosed spend
            </div>
            <div className="mt-1 font-mono text-heading font-semibold tabular-nums text-foreground">
              {formatPacMoney(totalSpent, countryId, { compact: true })}
            </div>
            <div className="mt-0.5 text-body-sm text-muted">Ads, lobbying, and payouts</div>
          </div>

          <div
            className={`rounded-xl border px-4 py-3 shadow-card ${
              restrictedCount > 0 ? "border-error/40 bg-error/5" : "border-card-border bg-card"
            }`}
          >
            <div className="text-body-sm font-medium uppercase tracking-[0.06em] text-muted">
              Under restriction
            </div>
            <div
              className={`mt-1 font-mono text-heading font-semibold tabular-nums ${
                restrictedCount > 0 ? "text-error" : "text-foreground"
              }`}
            >
              {restrictedCount}
            </div>
            <div className="mt-0.5 text-body-sm text-muted">
              {restrictedCount > 0 ? "Blocked by high scrutiny" : "All groups eligible to spend"}
            </div>
          </div>
        </div>
      </header>

      {error && (
        <p
          role="alert"
          className="rounded-lg border border-error/50 bg-card px-3.5 py-2.5 text-body-sm text-error"
        >
          {error}
        </p>
      )}

      {data && !data.rules.enabled && (
        <p className="rounded-lg border border-card-border bg-card px-3.5 py-2.5 text-body-sm text-muted">
          Political groups are not enabled in this country.
        </p>
      )}

      {viewerCurrentGroup && !showFoundForm && kindFilter === "all" && !search.trim() && (
        <div
          className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-4 py-3 shadow-card ${
            viewerCurrentGroup.restricted
              ? "border-card-border border-l-4 border-l-error"
              : "border-card-border border-l-4 border-l-primary"
          }`}
        >
          <div className="flex min-w-0 items-center gap-3">
            <PoliticalGroupLogo
              name={viewerCurrentGroup.name}
              kind={viewerCurrentGroup.kind}
              policyArea={viewerCurrentGroup.policyArea}
              sourceKey={viewerCurrentGroup.sourceKey}
              logoUrl={viewerCurrentGroup.logoUrl}
              sponsor={viewerCurrentGroup.sponsor}
              countryId={viewerCurrentGroup.countryId}
              size="sm"
            />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-body-sm font-medium uppercase tracking-[0.06em] text-muted">
                  Your group
                </span>
                <Badge color={viewerCurrentGroup.isHead ? "info" : "default"}>
                  {viewerCurrentGroup.isHead ? "Leader" : "Member"}
                </Badge>
                {viewerCurrentGroup.restricted && (
                  <Badge color="error">
                    Restricted until Turn {viewerCurrentGroup.restrictedUntilTurn}
                  </Badge>
                )}
              </div>
              <div className="truncate font-semibold text-foreground">
                {viewerCurrentGroup.name}
              </div>
              <div className="text-body-sm tabular-nums text-muted">
                {formatPacMoney(viewerCurrentGroup.treasury, countryId, { compact: true })} treasury
                · {viewerCurrentGroup.actionBudget} AP available · Scrutiny{" "}
                {viewerCurrentGroup.scrutiny}/{data?.rules.scrutinyThreshold ?? 60}
              </div>
            </div>
          </div>
          <Link href={`/pacs/${viewerCurrentGroup.id}`} className={PAC_BTN_PRIMARY}>
            {viewerCurrentGroup.isHead ? "Open group & desk" : "Open your group"}
          </Link>
        </div>
      )}

      {createStatus && (
        <div
          role={createStatus.tone === "error" ? "alert" : "status"}
          className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card px-3.5 py-2.5 text-body-sm ${
            createStatus.tone === "error"
              ? "border-error/50 text-error"
              : "border-card-border text-foreground"
          }`}
        >
          <span>{createStatus.text}</span>
          <div className="flex items-center gap-3">
            {createStatus.createdId && (
              <Link
                href={`/pacs/${createStatus.createdId}`}
                className="font-medium text-primary hover:underline"
              >
                Open group
              </Link>
            )}
            <button
              type="button"
              onClick={() => setCreateStatus(null)}
              className="text-muted hover:text-foreground"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {showFoundForm && canFound && data && (
        <Card className="shadow-card">
          <div className="space-y-3 text-body-sm">
            <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-card-border pb-2.5">
              <span className="text-body font-semibold text-foreground">
                Found a new political group
              </span>
              <span className="font-mono tabular-nums text-muted">
                Cost: {formatPacMoney(data.rules.charterCost, countryId)} campaign funds ·{" "}
                {data.rules.charterActions} AP
              </span>
            </div>

            {data.viewerGroupId ? (
              <p className="text-body-sm text-muted">
                You already belong to{" "}
                {viewerCurrentGroup ? (
                  <Link
                    href={`/pacs/${viewerCurrentGroup.id}`}
                    className="font-medium text-primary hover:underline"
                  >
                    {viewerCurrentGroup.name}
                  </Link>
                ) : (
                  <Link
                    href={`/pacs/${data.viewerGroupId}`}
                    className="font-medium text-primary hover:underline"
                  >
                    another political group
                  </Link>
                )}
                . Leave your current group before founding a new one.
              </p>
            ) : (
              <form
                className="space-y-3"
                onSubmit={(event) => {
                  event.preventDefault();
                  void createGroup();
                }}
              >
                <div className="grid gap-3 sm:grid-cols-2">
                  <label htmlFor="pac-name" className="block text-muted">
                    Group name
                    <input
                      id="pac-name"
                      type="text"
                      required
                      maxLength={60}
                      value={name}
                      disabled={busy}
                      onChange={(event) => setName(event.target.value)}
                      placeholder="For example: Civic Future Fund"
                      className={`${PAC_INPUT_CLASS} mt-1`}
                    />
                  </label>
                  <label htmlFor="pac-policy-area" className="block text-muted">
                    Main policy focus
                    <input
                      id="pac-policy-area"
                      type="text"
                      required
                      maxLength={40}
                      value={policyArea}
                      disabled={busy}
                      onChange={(event) => setPolicyArea(event.target.value)}
                      placeholder="For example: Education or Infrastructure"
                      className={`${PAC_INPUT_CLASS} mt-1`}
                    />
                  </label>
                  <label htmlFor="pac-description" className="block text-muted sm:col-span-2">
                    Short description (optional)
                    <input
                      id="pac-description"
                      type="text"
                      maxLength={240}
                      value={description}
                      disabled={busy}
                      onChange={(event) => setDescription(event.target.value)}
                      placeholder="Who the group represents and what it wants to change"
                      className={`${PAC_INPUT_CLASS} mt-1`}
                    />
                  </label>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="submit"
                    disabled={busy || name.trim().length < 2 || policyArea.trim().length < 2}
                    className={PAC_BTN_PRIMARY}
                  >
                    {busy ? "Founding..." : "Found group"}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setShowFoundForm(false)}
                    className={PAC_BTN_SECONDARY}
                  >
                    Cancel
                  </button>
                </div>
              </form>
            )}
          </div>
        </Card>
      )}

      <div className="space-y-3">
        <div className="flex flex-col gap-3 border-b border-card-border sm:flex-row sm:items-end sm:justify-between">
          <PacUnderlineTabs
            ariaLabel="Filter political groups by type"
            value={kindFilter}
            onChange={setKindFilter}
            flush={false}
            options={[
              { value: "all", label: "All", count: kindCounts.all },
              { value: "established", label: "Established" },
              { value: "player", label: "Member-founded" },
              { value: "party", label: "Party" },
              { value: "union", label: "Union" },
            ]}
          />
          <div className="flex w-full flex-col gap-2 pb-2 sm:w-auto sm:flex-row sm:items-center">
            <input
              type="search"
              aria-label="Filter groups by name, leader, or focus"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search groups..."
              className="h-8 w-full min-w-0 rounded-md border border-card-border bg-card px-2.5 text-body-sm text-foreground placeholder:text-muted/70 focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary sm:w-48"
            />
            <select
              aria-label="Sort political groups"
              value={sortBy}
              onChange={(event) => setSortBy(event.target.value as DirectorySort)}
              className={`${PAC_SELECT_CLASS} w-full bg-card sm:w-auto`}
            >
              <option value="treasury">Sort: Cash on hand</option>
              <option value="spent">Sort: Money spent</option>
              <option value="donors">Sort: Donors</option>
            </select>
          </div>
        </div>

        {filteredGroups.length === 0 ? (
          <Card className="shadow-card">
            <p className="py-6 text-center text-body-sm text-muted">
              {groups.length === 0
                ? "No political groups exist here yet. The first player to found one becomes its leader."
                : "No political groups match your filter."}
            </p>
          </Card>
        ) : (
          <Card padding="none" className="shadow-card">
            <div className="divide-y divide-card-border md:hidden">
              {filteredGroups.map((group) => {
                const roleTag = group.isHead ? "Leader" : group.isMember ? "Member" : null;
                const spent = group.totalSpent ?? 0;
                const raised = Math.max(group.totalRaised ?? 0, group.treasury, spent, 1);
                const spendShare = Math.min(100, Math.round((spent / raised) * 100));
                return (
                  <div key={group.id} className="space-y-3 p-4">
                    <div className="flex items-start gap-3">
                      <PoliticalGroupLogo
                        name={group.name}
                        kind={group.kind}
                        policyArea={group.policyArea}
                        sourceKey={group.sourceKey}
                        logoUrl={group.logoUrl}
                        sponsor={group.sponsor}
                        countryId={group.countryId}
                        size="sm"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Link
                            href={`/pacs/${group.id}`}
                            className="font-semibold text-primary hover:underline"
                          >
                            {group.name}
                          </Link>
                          {roleTag && <Badge color="info">{roleTag}</Badge>}
                          {group.restricted && (
                            <Badge color="error">
                              Restricted (Turn {group.restrictedUntilTurn})
                            </Badge>
                          )}
                        </div>
                        <div className="mt-0.5 text-body-sm text-muted">
                          {politicalGroupKindLabel(group.kind)} ·{" "}
                          {policyAreaLabel(group.policyArea)}
                        </div>
                      </div>
                      <div className="shrink-0 text-right">
                        <div className="font-mono font-semibold tabular-nums text-foreground">
                          {formatPacMoney(group.treasury, group.countryId, { compact: true })}
                        </div>
                        <div className="text-body-sm text-muted">cash</div>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3 border-t border-card-border/60 pt-2.5 text-body-sm">
                      <div className="min-w-0">
                        <div className="text-body-sm text-muted">Controlled by</div>
                        <div className="mt-1">
                          <ControlSummary group={group} />
                        </div>
                      </div>
                      <div className="min-w-0 text-right">
                        <div className="text-body-sm text-muted">Backers</div>
                        <div className="mt-1 tabular-nums text-foreground">
                          {group.donorCount} donor{group.donorCount === 1 ? "" : "s"} ·{" "}
                          {group.memberCount} member{group.memberCount === 1 ? "" : "s"}
                        </div>
                        {group.topDonor && (
                          <div className="truncate text-body-sm text-muted">
                            Top:{" "}
                            <PacEntityLink
                              kind={group.topDonor.kind}
                              id={group.topDonor.id}
                              name={group.topDonor.name}
                              className="text-primary hover:underline"
                            />
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="space-y-1 border-t border-card-border/60 pt-2.5 text-body-sm">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-muted">Disclosed spend</span>
                        {spent > 0 ? (
                          <span className="font-mono font-medium tabular-nums text-foreground">
                            {formatPacMoney(spent, group.countryId, { compact: true })} spent
                            {group.topRecipient ? (
                              <>
                                {" "}
                                ·{" "}
                                <PacEntityLink
                                  kind={group.topRecipient.kind}
                                  id={group.topRecipient.id}
                                  name={group.topRecipient.name}
                                  className="text-primary hover:underline"
                                />
                              </>
                            ) : null}
                          </span>
                        ) : (
                          <span className="text-muted">No spending yet</span>
                        )}
                      </div>
                      {spent > 0 && (
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-card-border/70">
                          <div
                            className="h-full rounded-full bg-primary"
                            style={{ width: `${spendShare}%` }}
                          />
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="hidden overflow-x-auto md:block">
              <table className="w-full table-fixed border-collapse text-body-sm">
                <colgroup>
                  <col className="w-[27%]" />
                  <col className="w-[20%]" />
                  <col className="w-[12%]" />
                  <col className="w-[23%]" />
                  <col className="w-[18%]" />
                </colgroup>
                <thead>
                  <tr className="border-b border-card-border bg-card-elevated/40 text-body-sm uppercase tracking-[0.06em] text-muted">
                    <th className="py-2.5 pl-4 pr-3 text-left font-medium">Group</th>
                    <th className="px-3 py-2.5 text-left font-medium">Controlled by</th>
                    <th className="px-3 py-2.5 text-right font-medium">Cash</th>
                    <th className="px-3 py-2.5 text-left font-medium">Where the money goes</th>
                    <th className="py-2.5 pl-3 pr-4 text-right font-medium">Backers</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-card-border/60">
                  {filteredGroups.map((group) => {
                    const roleTag = group.isHead ? "Leader" : group.isMember ? "Member" : null;
                    const spent = group.totalSpent ?? 0;
                    const raised = Math.max(group.totalRaised ?? 0, group.treasury, spent, 1);
                    const spendShare = Math.min(100, Math.round((spent / raised) * 100));
                    return (
                      <tr key={group.id} className="transition-colors hover:bg-card-elevated/35">
                        <td className="py-3 pl-4 pr-3">
                          <div className="flex items-center gap-3">
                            <PoliticalGroupLogo
                              name={group.name}
                              kind={group.kind}
                              policyArea={group.policyArea}
                              sourceKey={group.sourceKey}
                              logoUrl={group.logoUrl}
                              sponsor={group.sponsor}
                              countryId={group.countryId}
                              size="sm"
                            />
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <Link
                                  href={`/pacs/${group.id}`}
                                  className="font-semibold text-primary hover:underline"
                                >
                                  {group.name}
                                </Link>
                                {roleTag && <Badge color="info">{roleTag}</Badge>}
                                {group.restricted && (
                                  <Badge color="error">
                                    Restricted until Turn {group.restrictedUntilTurn}
                                  </Badge>
                                )}
                              </div>
                              <div className="text-body-sm text-muted">
                                {politicalGroupKindLabel(group.kind)} ·{" "}
                                {policyAreaLabel(group.policyArea)}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="px-3 py-3">
                          <ControlSummary group={group} />
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 text-right">
                          <div className="font-mono font-semibold tabular-nums text-foreground">
                            {formatPacMoney(group.treasury, group.countryId, { compact: true })}
                          </div>
                          {group.disbursementPct > 0 && (
                            <div className="text-body-sm text-muted">
                              {Math.round(group.disbursementPct * 100)}% to members
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-3">
                          {spent > 0 ? (
                            <div className="max-w-xs space-y-1">
                              <div className="flex items-baseline justify-between gap-2">
                                <span className="font-mono font-medium tabular-nums text-foreground">
                                  {formatPacMoney(spent, group.countryId, { compact: true })} spent
                                </span>
                                <span className="font-mono text-body-sm tabular-nums text-muted">
                                  {spendShare}% of raised
                                </span>
                              </div>
                              <div className="h-1.5 w-full overflow-hidden rounded-full bg-card-border/70">
                                <div
                                  className="h-full rounded-full bg-primary"
                                  style={{ width: `${spendShare}%` }}
                                />
                              </div>
                              {group.topRecipient && (
                                <div className="truncate text-body-sm text-muted">
                                  Top:{" "}
                                  <PacEntityLink
                                    kind={group.topRecipient.kind}
                                    id={group.topRecipient.id}
                                    name={group.topRecipient.name}
                                    className="font-medium text-primary hover:underline"
                                  />{" "}
                                  (
                                  {recipientCategoryLabel(
                                    group.topRecipient.category
                                  ).toLowerCase()}{" "}
                                  ·{" "}
                                  {formatPacMoney(group.topRecipient.amount, group.countryId, {
                                    compact: true,
                                  })}
                                  )
                                </div>
                              )}
                            </div>
                          ) : (
                            <span className="text-muted">No spending yet</span>
                          )}
                        </td>
                        <td className="py-3 pl-3 pr-4 text-right tabular-nums text-muted">
                          <div className="truncate text-foreground">
                            {group.donorCount} donor{group.donorCount === 1 ? "" : "s"} ·{" "}
                            {group.memberCount} member{group.memberCount === 1 ? "" : "s"}
                          </div>
                          {group.topDonor && (
                            <div className="truncate text-body-sm">
                              <PacEntityLink
                                kind={group.topDonor.kind}
                                id={group.topDonor.id}
                                name={group.topDonor.name}
                                className="font-medium text-primary hover:underline"
                              />{" "}
                              (
                              {formatPacMoney(group.topDonor.amount, group.countryId, {
                                compact: true,
                              })}
                              )
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Card>
        )}
      </div>
    </div>
  );
}
