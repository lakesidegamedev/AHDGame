"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Button, Input, Label } from "@/components/ui";
import { PoliticalGroupLogo, type GroupLogoSponsor } from "@/components/pacs/PoliticalGroupLogo";
import { apiErrorText } from "@/lib/errors/catalog";
import { countryLabel, politicalGroupKindLabel, policyAreaLabel } from "@/lib/pacs/labels";
import { formatCount } from "@/lib/ui/numbers";

interface GroupCard {
  id: string;
  name: string;
  kind: string;
  policyArea: string;
  description: string | null;
  countryId: string;
  treasury: number;
  actionBudget: number;
  disbursementPct: number;
  scrutiny: number;
  restricted: boolean;
  headCharacterId: string | null;
  headName: string | null;
  headHref: string | null;
  sponsor: GroupLogoSponsor | null;
  memberCount: number;
  donorCount: number;
  votingPower: number;
  isMember: boolean;
  isHead: boolean;
  sponsored: boolean;
  rulesEnabled: boolean;
}

interface PacListResponse {
  countryId: string;
  viewerCharacterId: string | null;
  groups: GroupCard[];
  rules: {
    enabled: boolean;
    charterCost: number;
    charterActions: number;
    defaultActionBudget: number;
    minContribution: number;
    maxContribution: number;
  };
}

function GroupCardView({ group }: { group: GroupCard }) {
  const kindLabel = politicalGroupKindLabel(group.kind);
  const focusLabel = policyAreaLabel(group.policyArea);
  const roleLabel = group.isHead
    ? "You lead this group"
    : group.isMember
      ? "You are a member"
      : null;

  return (
    <article className="rounded-xl border border-card-border bg-card p-4 sm:p-5">
      <div className="flex items-start gap-3 sm:gap-4">
        <PoliticalGroupLogo
          name={group.name}
          kind={group.kind}
          policyArea={group.policyArea}
          sponsor={group.sponsor}
          countryId={group.countryId}
          size="md"
        />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
            <div className="min-w-0">
              <h2 className="text-body-lg font-semibold text-foreground">
                <Link
                  href={`/pacs/${group.id}`}
                  className="break-words text-primary-ink hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-card"
                >
                  {group.name}
                </Link>
              </h2>
              <p className="mt-0.5 text-body-sm text-muted">
                {kindLabel} · {focusLabel}
              </p>
            </div>
            {roleLabel && (
              <span className="text-body-sm font-medium text-primary-ink">{roleLabel}</span>
            )}
          </div>

          {group.description && (
            <p className="mt-2 break-words text-body-sm text-foreground/90">{group.description}</p>
          )}

          <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-body-sm sm:grid-cols-4">
            <div>
              <dt className="text-muted">Treasury</dt>
              <dd className="font-medium tabular-nums">{formatCount(group.treasury)}</dd>
            </div>
            <div>
              <dt className="text-muted">Action points</dt>
              <dd className="font-medium tabular-nums">{group.actionBudget}</dd>
            </div>
            <div>
              <dt className="text-muted">Members</dt>
              <dd className="font-medium tabular-nums">{group.memberCount}</dd>
            </div>
            <div>
              <dt className="text-muted">Donors</dt>
              <dd className="font-medium tabular-nums">{group.donorCount}</dd>
            </div>
          </dl>

          <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-body-sm text-muted">
            {group.sponsor && (
              <span>
                Sponsored by{" "}
                <Link
                  href={group.sponsor.href}
                  className="font-medium text-primary-ink hover:underline"
                >
                  {group.sponsor.name}
                </Link>
              </span>
            )}
            {group.headHref ? (
              <span>
                Led by{" "}
                <Link
                  href={group.headHref}
                  className="font-medium text-primary-ink hover:underline"
                >
                  {group.headName ?? "Player"}
                </Link>
              </span>
            ) : (
              <span>No head yet</span>
            )}
            {group.restricted && (
              <span className="font-medium text-error">Restricted by scrutiny</span>
            )}
          </div>
        </div>
      </div>
    </article>
  );
}

export default function PacsPage() {
  const [data, setData] = useState<PacListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [policyArea, setPolicyArea] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [createMessage, setCreateMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch("/api/pacs", { cache: "no-store" });
      const json = await response.json();
      if (!response.ok) {
        setError(apiErrorText(json, "Could not load political groups."));
        return;
      }
      setData(json as PacListResponse);
    } catch {
      setError("Could not load political groups.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function createGroup() {
    if (busy) return;
    setBusy(true);
    setCreateMessage(null);
    try {
      const response = await fetch("/api/pacs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, policyArea, description: description || undefined }),
      });
      const json = await response.json();
      if (!response.ok) {
        setCreateMessage(apiErrorText(json, "Could not found the group."));
        return;
      }
      setName("");
      setPolicyArea("");
      setDescription("");
      setCreateMessage("Group founded. You are its first member and head.");
      await load();
    } catch {
      setCreateMessage("Network error. The group was not founded.");
    } finally {
      setBusy(false);
    }
  }

  if (loading && !data) {
    return (
      <main className="mx-auto max-w-5xl space-y-4 px-4 py-5 sm:px-6">
        <h1 className="text-heading font-semibold">PACs and interest groups</h1>
        <p className="text-body text-muted">Loading political groups...</p>
      </main>
    );
  }

  const groups = data?.groups ?? [];
  const showFoundForm = Boolean(data?.viewerCharacterId && data.rules.enabled);

  return (
    <main className="mx-auto max-w-5xl space-y-6 px-4 py-5 sm:px-6">
      <header className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-heading font-semibold text-foreground">PACs and interest groups</h1>
          <span className="rounded-md border border-card-border px-2 py-1 text-body-sm text-muted">
            {countryLabel(data?.countryId)}
          </span>
        </div>
        <p className="max-w-3xl text-body text-muted">
          Political groups pool campaign money, elect a leader, fund ads, and lobby bills. They can
          be founded by players or seeded as established, party, and union PACs. Open a group to see
          who runs it, who funds it, and what you can do.
        </p>
      </header>

      {error && (
        <p
          role="alert"
          className="rounded-lg border border-error/50 bg-card p-3 text-body-sm text-error"
        >
          {error}
        </p>
      )}

      <section className="rounded-xl border border-card-border bg-card p-4 sm:p-5">
        <h2 className="text-body-lg font-semibold text-foreground">How groups work</h2>
        <ol className="mt-3 grid gap-4 sm:grid-cols-3">
          <li className="flex gap-3">
            <span className="text-body font-semibold text-primary-ink tabular-nums">1.</span>
            <div className="min-w-0">
              <h3 className="text-body-lg font-semibold text-foreground">Join or found a group</h3>
              <p className="mt-1 text-body-sm text-muted">
                A player can belong to one group at a time. Founding a group makes you its first
                member and head.
              </p>
            </div>
          </li>
          <li className="flex gap-3">
            <span className="text-body font-semibold text-primary-ink tabular-nums">2.</span>
            <div className="min-w-0">
              <h3 className="text-body-lg font-semibold text-foreground">Fund the group</h3>
              <p className="mt-1 text-body-sm text-muted">
                Players give campaign funds and companies can give once or target the group every
                turn. Contributions set dollar-weighted voting power.
              </p>
            </div>
          </li>
          <li className="flex gap-3">
            <span className="text-body font-semibold text-primary-ink tabular-nums">3.</span>
            <div className="min-w-0">
              <h3 className="text-body-lg font-semibold text-foreground">Lobby and campaign</h3>
              <p className="mt-1 text-body-sm text-muted">
                The group head sets the share paid back to player donors, buys disclosed ads, and
                offers campaign funds to sway bill votes.
              </p>
            </div>
          </li>
        </ol>
      </section>

      {data && !data.rules.enabled && (
        <p className="rounded-lg border border-card-border bg-card p-3 text-body-sm text-muted">
          Political groups are not enabled in this country.
        </p>
      )}

      {!data?.viewerCharacterId && data?.rules.enabled && (
        <section className="rounded-xl border border-card-border bg-card p-4 sm:p-5">
          <h2 className="text-body-lg font-semibold text-foreground">Join or found a group</h2>
          <p className="mt-1 text-body-sm text-muted">
            Sign in with a character to join a group, contribute campaign funds, or found your own.
          </p>
          <Link
            href="/login"
            className="mt-3 inline-flex min-h-11 items-center rounded-lg border border-card-border bg-card px-4 py-2 text-body font-medium text-foreground hover:border-muted/40 hover:bg-card/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-card"
          >
            Sign in
          </Link>
        </section>
      )}

      {showFoundForm && data && (
        <details className="rounded-xl border border-card-border bg-card p-4 sm:p-5">
          <summary className="flex cursor-pointer flex-wrap items-baseline justify-between gap-2 text-body-lg font-semibold text-foreground">
            <span>Found a new political group</span>
            <span className="text-body-sm font-normal text-muted">
              {formatCount(data.rules.charterCost)} campaign funds and {data.rules.charterActions}{" "}
              action{data.rules.charterActions === 1 ? "" : "s"}
            </span>
          </summary>
          <form
            className="mt-4 space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              void createGroup();
            }}
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <Label htmlFor="pac-name" required>
                  Group name
                </Label>
                <Input
                  id="pac-name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="For example: Civic Future Fund"
                  maxLength={60}
                  className="text-body-lg sm:text-body"
                />
              </div>
              <div>
                <Label htmlFor="pac-policy-area" required>
                  Main policy focus
                </Label>
                <Input
                  id="pac-policy-area"
                  value={policyArea}
                  onChange={(event) => setPolicyArea(event.target.value)}
                  placeholder="For example: Education or Environment"
                  maxLength={40}
                  className="text-body-lg sm:text-body"
                />
              </div>
              <div className="sm:col-span-2">
                <Label htmlFor="pac-description">Short description (optional)</Label>
                <Input
                  id="pac-description"
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                  placeholder="Who the group represents and what it wants to change"
                  maxLength={240}
                  className="text-body-lg sm:text-body"
                />
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Button
                type="submit"
                size="lg"
                disabled={busy || name.trim().length < 2 || policyArea.trim().length < 2}
              >
                {busy ? "Founding..." : "Found group"}
              </Button>
              {createMessage && (
                <span role="status" className="text-body-sm text-muted">
                  {createMessage}
                </span>
              )}
            </div>
          </form>
        </details>
      )}

      <section className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-body-lg font-semibold text-foreground">
            Groups in {countryLabel(data?.countryId)}
          </h2>
          {groups.length > 0 && (
            <span className="text-body-sm text-muted">
              {groups.length} group{groups.length === 1 ? "" : "s"}
            </span>
          )}
        </div>
        {groups.length === 0 ? (
          <p className="rounded-xl border border-dashed border-card-border p-6 text-center text-body text-muted">
            No political groups exist here yet. The first player to found one becomes its head.
          </p>
        ) : (
          groups.map((group) => <GroupCardView key={group.id} group={group} />)
        )}
      </section>
    </main>
  );
}
