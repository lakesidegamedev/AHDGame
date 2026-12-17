"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui";
import { apiErrorText } from "@/lib/errors/catalog";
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
      setCreateMessage("Political group founded.");
      await load();
    } catch {
      setCreateMessage("Network error. The group was not founded.");
    } finally {
      setBusy(false);
    }
  }

  if (loading && !data) {
    return (
      <main className="mx-auto max-w-5xl space-y-4 p-4">
        <h1 className="text-heading font-semibold">PACs and Interest Groups</h1>
        <p className="text-body text-muted">Loading political groups...</p>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-5xl space-y-6 p-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-heading font-semibold">PACs and Interest Groups</h1>
          <p className="text-body-sm text-muted">
            Fund political groups, lobby bills, and buy disclosed campaign ads.
          </p>
        </div>
        <span className="text-body-sm text-muted">{data?.countryId ?? "US"}</span>
      </div>

      {error && (
        <p
          role="alert"
          className="rounded-lg border border-card-border p-3 text-body-sm text-error"
        >
          {error}
        </p>
      )}

      {data?.viewerCharacterId && data.rules.enabled && (
        <section className="rounded-xl border border-card-border bg-card p-4">
          <h2 className="text-body-lg font-semibold text-foreground">Found a political group</h2>
          <p className="mt-1 text-body-sm text-muted">
            Costs {formatCount(data.rules.charterCost)} campaign funds and{" "}
            {data.rules.charterActions} action{data.rules.charterActions === 1 ? "" : "s"}.
          </p>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              aria-label="Group name"
              placeholder="Group name"
              maxLength={60}
              className="rounded-md border border-card-border bg-background px-3 py-2 text-body-sm text-foreground"
            />
            <input
              value={policyArea}
              onChange={(event) => setPolicyArea(event.target.value)}
              aria-label="Policy area"
              placeholder="Policy area"
              maxLength={40}
              className="rounded-md border border-card-border bg-background px-3 py-2 text-body-sm text-foreground"
            />
            <input
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              aria-label="Description (optional)"
              placeholder="Description (optional)"
              maxLength={240}
              className="rounded-md border border-card-border bg-background px-3 py-2 text-body-sm text-foreground sm:col-span-2"
            />
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <Button
              type="button"
              disabled={busy || name.trim().length < 2 || policyArea.trim().length < 2}
              onClick={() => void createGroup()}
            >
              {busy ? "Founding..." : "Found group"}
            </Button>
            {createMessage && (
              <span role="status" className="text-body-sm text-muted">
                {createMessage}
              </span>
            )}
          </div>
        </section>
      )}

      <section className="space-y-3">
        {(data?.groups ?? []).length === 0 ? (
          <p className="text-body text-muted">No political groups exist in this country yet.</p>
        ) : (
          (data?.groups ?? []).map((group) => (
            <Link
              key={group.id}
              href={`/pacs/${group.id}`}
              className="block rounded-xl border border-card-border bg-card p-4 hover:border-foreground"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div>
                  <h2 className="text-body-lg font-semibold text-foreground">{group.name}</h2>
                  <p className="text-body-sm text-muted">
                    {group.kind} group · {group.policyArea}
                    {group.headName ? ` · Head: ${group.headName}` : " · No head"}
                  </p>
                </div>
                <div className="text-right text-body-sm text-muted tabular-nums">
                  <div>Treasury {formatCount(group.treasury)}</div>
                  <div>
                    {group.memberCount} member{group.memberCount === 1 ? "" : "s"} ·{" "}
                    {group.donorCount} donor{group.donorCount === 1 ? "" : "s"}
                  </div>
                </div>
              </div>
              {group.description && (
                <p className="mt-2 text-body-sm text-muted">{group.description}</p>
              )}
              <div className="mt-2 flex flex-wrap gap-2 text-body-sm">
                <span className="rounded-full border border-card-border px-2 py-0.5">
                  Actions {group.actionBudget}
                </span>
                <span className="rounded-full border border-card-border px-2 py-0.5">
                  Scrutiny {Math.round(group.scrutiny)}
                </span>
                {group.restricted && (
                  <span className="rounded-full border border-error/50 px-2 py-0.5 text-error">
                    Restricted
                  </span>
                )}
                {group.isHead && (
                  <span className="rounded-full border border-primary/50 px-2 py-0.5 text-primary">
                    You are head
                  </span>
                )}
                {group.isMember && (
                  <span className="rounded-full border border-card-border px-2 py-0.5">Member</span>
                )}
              </div>
            </Link>
          ))
        )}
      </section>
    </main>
  );
}
