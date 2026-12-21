"use client";

import { useState, useEffect } from "react";
import { AchievementIcon } from "@/lib/utils/achievementIcons";
import { apiErrorText } from "@/lib/errors/catalog";
import { fetchAdminDirectoryUsers } from "../userDirectory";
import { EARNED_AS_NAME_MAX_LENGTH } from "@/lib/achievements/earnedAs";

interface AchievementRow {
  id: string;
  slug: string;
  name: string;
  description: string;
  icon: string;
  category: string;
  triggerType: string;
  order: number;
  earnedCount: number;
}

interface CharacterOption {
  id: string;
  name: string;
}

type ActionTab = "grant" | "revoke" | "bulk";

interface AchievementsTabProps {
  context?: "admin" | "moderator";
}

export function AchievementsTab({ context = "admin" }: AchievementsTabProps) {
  const apiBase = context === "moderator" ? "/api/moderator" : "/api/admin";
  const [achievements, setAchievements] = useState<AchievementRow[]>([]);
  const [characters, setCharacters] = useState<CharacterOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [activeTab, setActiveTab] = useState<ActionTab>("grant");
  const [grantCharacterId, setGrantCharacterId] = useState("");
  const [grantSlug, setGrantSlug] = useState("");
  const [grantEarnedAs, setGrantEarnedAs] = useState("");
  const [revokeCharacterId, setRevokeCharacterId] = useState("");
  const [revokeSlug, setRevokeSlug] = useState("");
  const [bulkSlug, setBulkSlug] = useState("alpha_tester");
  const [actionLoading, setActionLoading] = useState(false);
  const [actionMsg, setActionMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const [seedLoading, setSeedLoading] = useState(false);
  const [syncLoading, setSyncLoading] = useState(false);

  const fetchData = async () => {
    try {
      setLoading(true);
      const [achRes, directoryUsers] = await Promise.all([
        fetch(`${apiBase}/achievements`),
        fetchAdminDirectoryUsers(apiBase),
      ]);
      const achData = await achRes.json();
      if (achRes.ok) setAchievements(achData.achievements ?? []);
      const chars = directoryUsers
        .filter((u) => u.characterId)
        .map((u) => ({ id: u.characterId!, name: u.characterName ?? "Unknown character" }));
      setCharacters(chars);
    } catch {
      setError("Failed to load data");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial async data load
    fetchData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const postAchievement = async (action: string, body: Record<string, string>) => {
    setActionLoading(true);
    setActionMsg(null);
    try {
      const res = await fetch(`${apiBase}/achievements/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (res.ok) {
        setActionMsg({ text: data.message, ok: true });
        fetchData();
      } else {
        setActionMsg({ text: apiErrorText(data, "Failed"), ok: false });
      }
    } catch {
      setActionMsg({ text: "Network error", ok: false });
    } finally {
      setActionLoading(false);
    }
  };

  const handleGrant = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!grantCharacterId || !grantSlug) return;
    const earnedAs = grantEarnedAs.trim();
    await postAchievement("grant", {
      characterId: grantCharacterId,
      achievementSlug: grantSlug,
      ...(earnedAs ? { earnedAs } : {}),
    });
  };

  const handleRevoke = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!revokeCharacterId || !revokeSlug) return;
    await postAchievement("revoke", {
      characterId: revokeCharacterId,
      achievementSlug: revokeSlug,
    });
  };

  const handleBulkGrant = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!confirm(`Grant "${bulkSlug}" to ALL characters?`)) return;
    await postAchievement("bulk-grant", { achievementSlug: bulkSlug });
  };

  const handleSyncNames = async () => {
    setSyncLoading(true);
    setActionMsg(null);
    try {
      const res = await fetch(`${apiBase}/achievements/seed`, { method: "PATCH" });
      const data = await res.json();
      if (res.ok && data.success) {
        setActionMsg({ text: data.message, ok: true });
        fetchData();
      } else {
        setActionMsg({ text: data.message ?? apiErrorText(data, "Sync failed"), ok: false });
      }
    } catch {
      setActionMsg({ text: "Network error", ok: false });
    } finally {
      setSyncLoading(false);
    }
  };

  const handleSeedAchievements = async () => {
    setSeedLoading(true);
    setActionMsg(null);
    try {
      const res = await fetch(`${apiBase}/achievements/seed`, { method: "POST" });
      const data = await res.json();
      if (res.ok && data.success) {
        setActionMsg({ text: data.message, ok: true });
        fetchData();
      } else {
        setActionMsg({ text: data.message ?? apiErrorText(data, "Seed failed"), ok: false });
      }
    } catch {
      setActionMsg({ text: "Network error", ok: false });
    } finally {
      setSeedLoading(false);
    }
  };

  if (loading) return <p className="text-muted">Loading...</p>;
  if (error) return <p className="text-red-400">{error}</p>;

  return (
    <div className="space-y-6">
      {/* Seed button */}
      <div className="flex items-center justify-between rounded-lg border border-amber-500/30 bg-amber-500/5 p-4">
        <div>
          <p className="text-body font-medium">Seed achievement definitions</p>
          <p className="mt-0.5 text-body-sm text-muted">
            Creates all achievement definitions from seed data (only when collection is empty)
          </p>
        </div>
        <button
          type="button"
          onClick={handleSeedAchievements}
          disabled={seedLoading}
          className="rounded-lg bg-amber-600 px-4 py-2 text-body font-medium text-white hover:bg-amber-700 disabled:opacity-50"
        >
          {seedLoading ? "Seeding..." : "Seed all"}
        </button>
        <button
          type="button"
          onClick={handleSyncNames}
          disabled={syncLoading}
          className="rounded-lg bg-primary px-4 py-2 text-body font-medium text-primary-foreground hover:bg-primary/90 disabled:bg-card-border disabled:text-muted disabled:hover:bg-card-border"
        >
          {syncLoading ? "Syncing..." : "Sync names"}
        </button>
      </div>

      {/* Action message */}
      {actionMsg && (
        <div
          className={`rounded-lg p-3 text-body ${actionMsg.ok ? "bg-green-500/10 border border-green-500/30 text-green-400" : "bg-red-500/10 border border-red-500/30 text-red-400"}`}
        >
          {actionMsg.text}
        </div>
      )}

      {/* Action forms */}
      <div className="rounded-xl border border-card-border bg-card overflow-hidden">
        {/* Tab buttons */}
        <div className="flex border-b border-card-border bg-background">
          {[
            { id: "grant" as const, label: "Grant to character" },
            { id: "revoke" as const, label: "Revoke from character" },
            { id: "bulk" as const, label: "Bulk grant to all" },
          ].map((tab) => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`rounded-full flex-1 px-4 py-1.5 text-body font-medium transition-colors ${
                activeTab === tab.id
                  ? "bg-primary text-primary-foreground"
                  : "text-muted hover:text-foreground hover:bg-card-elevated"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Form content */}
        <div className="p-6">
          {activeTab === "grant" && (
            <form onSubmit={handleGrant} className="space-y-4">
              <div>
                <label className="mb-2 block text-body font-medium">Character</label>
                <select
                  value={grantCharacterId}
                  onChange={(e) => setGrantCharacterId(e.target.value)}
                  className="w-full rounded-lg border border-card-border bg-background px-3 py-2.5 text-body focus:outline-none focus:ring-2 focus:ring-primary/50"
                >
                  <option value="">Select character</option>
                  {characters.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-2 block text-body font-medium">Achievement</label>
                <select
                  value={grantSlug}
                  onChange={(e) => setGrantSlug(e.target.value)}
                  className="w-full rounded-lg border border-card-border bg-background px-3 py-2.5 text-body focus:outline-none focus:ring-2 focus:ring-primary/50"
                >
                  <option value="">Select achievement</option>
                  {achievements.map((a) => (
                    <option key={a.id} value={a.slug}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="grant-earned-as" className="mb-2 block text-body font-medium">
                  Earned as (optional)
                </label>
                <input
                  id="grant-earned-as"
                  type="text"
                  value={grantEarnedAs}
                  maxLength={EARNED_AS_NAME_MAX_LENGTH}
                  onChange={(e) => setGrantEarnedAs(e.target.value)}
                  placeholder="Character name from an earlier iteration"
                  className="w-full rounded-lg border border-card-border bg-background px-3 py-2.5 text-body focus:outline-none focus:ring-2 focus:ring-primary/50"
                />
                <p className="mt-1 text-body-sm text-muted">
                  Leave blank to record the selected character. Fill in to show the award as earned
                  by an earlier character.
                </p>
              </div>
              <button
                type="submit"
                disabled={actionLoading || !grantCharacterId || !grantSlug}
                className="w-full rounded-lg bg-primary px-4 py-2.5 text-body font-medium text-primary-foreground hover:bg-primary/90 disabled:bg-card-border disabled:text-muted disabled:hover:bg-card-border"
              >
                Grant achievement
              </button>
            </form>
          )}

          {activeTab === "revoke" && (
            <form onSubmit={handleRevoke} className="space-y-4">
              <div>
                <label className="mb-2 block text-body font-medium">Character</label>
                <select
                  value={revokeCharacterId}
                  onChange={(e) => setRevokeCharacterId(e.target.value)}
                  className="w-full rounded-lg border border-card-border bg-background px-3 py-2.5 text-body focus:outline-none focus:ring-2 focus:ring-primary/50"
                >
                  <option value="">Select character</option>
                  {characters.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-2 block text-body font-medium">Achievement</label>
                <select
                  value={revokeSlug}
                  onChange={(e) => setRevokeSlug(e.target.value)}
                  className="w-full rounded-lg border border-card-border bg-background px-3 py-2.5 text-body focus:outline-none focus:ring-2 focus:ring-primary/50"
                >
                  <option value="">Select achievement</option>
                  {achievements.map((a) => (
                    <option key={a.id} value={a.slug}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="submit"
                disabled={actionLoading || !revokeCharacterId || !revokeSlug}
                className="w-full rounded-lg bg-red-600 px-4 py-2.5 text-body font-medium text-white hover:bg-red-700 disabled:opacity-50"
              >
                Revoke achievement
              </button>
            </form>
          )}

          {activeTab === "bulk" && (
            <form onSubmit={handleBulkGrant} className="space-y-4">
              <div>
                <label className="mb-2 block text-body font-medium">Achievement</label>
                <select
                  value={bulkSlug}
                  onChange={(e) => setBulkSlug(e.target.value)}
                  className="w-full rounded-lg border border-card-border bg-background px-3 py-2.5 text-body focus:outline-none focus:ring-2 focus:ring-primary/50"
                >
                  {achievements.map((a) => (
                    <option key={a.id} value={a.slug}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 text-body text-amber-400">
                ⚠ This will grant the selected achievement to{" "}
                <strong>all {characters.length} characters</strong>.
              </div>
              <button
                type="submit"
                disabled={actionLoading}
                className="w-full rounded-lg bg-amber-600 px-4 py-2.5 text-body font-medium text-white hover:bg-amber-700 disabled:opacity-50"
              >
                Grant to all characters
              </button>
            </form>
          )}
        </div>
      </div>

      {/* Achievement list */}
      <div className="rounded-xl border border-card-border bg-card overflow-hidden">
        <div className="border-b border-card-border bg-background px-4 py-3">
          <h3 className="font-semibold">All achievements</h3>
          <p className="mt-0.5 text-body-sm text-muted">
            {achievements.length} total achievement{achievements.length !== 1 ? "s" : ""}
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-body">
            <thead>
              <tr className="border-b border-card-border bg-card/50">
                <th className="px-4 py-3 text-left font-medium">Icon</th>
                <th className="px-4 py-3 text-left font-medium">Name</th>
                <th className="px-4 py-3 text-left font-medium">Slug</th>
                <th className="px-4 py-3 text-left font-medium">Category</th>
                <th className="px-4 py-3 text-right font-medium">Earned</th>
              </tr>
            </thead>
            <tbody>
              {achievements.map((a) => (
                <tr
                  key={a.id}
                  className="border-b border-card-border/50 hover:bg-background/50 transition-colors"
                >
                  <td className="px-4 py-3">
                    <AchievementIcon name={a.icon} slug={a.slug} className="h-6 w-6" />
                  </td>
                  <td className="px-4 py-3 font-medium">{a.name}</td>
                  <td className="px-4 py-3 font-mono text-body-sm text-muted">{a.slug}</td>
                  <td className="px-4 py-3 capitalize text-muted">{a.category}</td>
                  <td className="px-4 py-3 text-right font-semibold tabular-nums">
                    {a.earnedCount}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
