"use client";

import { apiErrorText } from "@/lib/errors/catalog";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";

import { useCallback, useEffect, useState } from "react";
import { StateFlag } from "@/components/StateFlag";
import { regionPartyApiUrl } from "@/lib/urls";
import { useToast } from "@/contexts/ToastContext";
import {
  InfluencePanelLoading,
  InfluencePanelError,
} from "@/components/influence/InfluencePanelShared";
import type { ActionOption, NPPOption } from "@/components/influence/types";
import { NppRosterPanel } from "@/components/influence/NppRosterPanel";
import { type CountryId } from "@/lib/constants/countriesCore";
import { COUNTRY_CLIENT_CONFIGS } from "@/lib/constants/countryClientConfig";

interface StatePartyInfluenceData {
  canRequestElectionPositions: boolean;
  electionRaces: Array<{
    id: string;
    name: string;
    candidates: Array<{ id: string; name: string }>;
  }>;
  partyId: string;
  partyName: string;
  stateId: string;
  politicalStrength: number;
  treasury: number;
  nppActionPoints: number;
  nppActionPointCap: number;
  nppActionPointRegen: number;
  actions: ActionOption[];
  npps: NPPOption[];
}

interface StatePartyInfluencePanelProps {
  countryId: string;
  stateId: string;
  stateName: string;
  partyId: string;
  partyColor: string;
  onPartyRefresh?: () => void | Promise<void>;
}

export function StatePartyInfluencePanel({
  countryId,
  stateId,
  stateName,
  partyId,
  partyColor,
  onPartyRefresh,
}: StatePartyInfluencePanelProps) {
  const t = useTranslations("parties.stateElectionPositions");
  const [selectedNpp, setSelectedNpp] = useState("");
  const [selectedRace, setSelectedRace] = useState("");
  const [selectedCandidate, setSelectedCandidate] = useState("");
  const [stance, setStance] = useState<"endorse_candidate" | "oppose_candidate">(
    "endorse_candidate"
  );
  const [requestBusy, setRequestBusy] = useState(false);
  const currencyCode =
    COUNTRY_CLIENT_CONFIGS[countryId.toUpperCase() as CountryId]?.currencyCode ?? "USD";
  const searchParams = useSearchParams();
  const { showToast } = useToast();
  const [data, setData] = useState<StatePartyInfluenceData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const fetchData = useCallback(
    async ({ background = false }: { background?: boolean } = {}) => {
      try {
        // Background refreshes (after an action) skip the full-panel loading swap so
        // the roster stays mounted and the NPP selection is preserved.
        if (!background) setLoading(true);
        setError("");
        const res = await fetch(`${regionPartyApiUrl(countryId, stateId, partyId)}/influence`);
        if (res.ok) {
          setData(await res.json());
        } else if (res.status === 401 || res.status === 403) {
          setData(null);
        } else {
          const json = await res.json();
          setError(apiErrorText(json, "Failed to load state party NPP management"));
        }
      } catch {
        setError("Network error");
      } finally {
        if (!background) setLoading(false);
      }
    },
    [countryId, partyId, stateId]
  );

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const handleExecute = useCallback(
    async (nppId: string, type: ActionOption["type"], count = 1) => {
      try {
        const res = await fetch(`${regionPartyApiUrl(countryId, stateId, partyId)}/influence`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            count === 1
              ? { nppId, influenceType: type, fundAmount: 0, context: {} }
              : {
                  queue: Array.from({ length: count }, () => ({
                    nppId,
                    influenceType: type,
                    fundAmount: 0,
                    context: {},
                  })),
                }
          ),
        });
        const json = await res.json().catch(() => ({}));
        if (res.ok) {
          if (count > 1 && json.results) {
            const completed = json.results.filter(
              (r: { outcome: string }) => r.outcome !== "error"
            ).length;
            const succeeded = json.results.filter((r: { success: boolean }) => r.success).length;
            const stopped = json.results.find((r: { outcome: string }) => r.outcome === "error");
            showToast(
              `${completed} of ${count} actions attempted, ${succeeded} succeeded.${stopped ? ` ${stopped.message}` : ""}`,
              "info"
            );
          } else if (json.message) showToast(json.message, json.success ? "success" : "info");
          await fetchData({ background: true });
          await onPartyRefresh?.();
          return { ok: true };
        }
        setError(apiErrorText(json, "Failed to execute state party influence"));
        return { ok: false };
      } catch {
        setError("Network error");
        return { ok: false };
      }
    },
    [countryId, stateId, partyId, fetchData, onPartyRefresh, showToast]
  );

  if (!loading && !data && !error) return null;
  if (loading) return <InfluencePanelLoading />;
  if (error && !data) return <InfluencePanelError message={error} />;
  if (!data) return null;

  const rosterNpps = data.npps.map((n) => ({ ...n, homeState: stateId }));
  const race = data.electionRaces?.find((item) => item.id === selectedRace);
  async function submitPosition() {
    if (!selectedNpp || !race || !selectedCandidate) return;
    setRequestBusy(true);
    setError("");
    try {
      const res = await fetch(`${regionPartyApiUrl(countryId, stateId, partyId)}/influence`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          nppId: selectedNpp,
          influenceType: stance,
          context: { electionId: race.id, candidateId: selectedCandidate },
        }),
      });
      const json = await res.json();
      if (!res.ok) setError(apiErrorText(json, t("error")));
      else {
        showToast(json.message, json.success ? "success" : "info");
        await fetchData({ background: true });
        await onPartyRefresh?.();
      }
    } catch {
      setError(t("error"));
    } finally {
      setRequestBusy(false);
    }
  }

  return (
    <div
      className="rounded-xl border bg-card p-6 shadow-card"
      style={{ borderColor: `${partyColor}45` }}
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h2 className="inline-flex items-center gap-2 text-heading font-semibold text-foreground">
          <StateFlag stateId={stateId} size="md" />
          <span>State party NPP management</span>
        </h2>
        <div className="flex items-center gap-4 text-body">
          <span>
            <span className="text-muted">Action points: </span>
            <span className="font-mono font-semibold tabular-nums text-foreground">
              {data.nppActionPoints ?? 0} / {data.nppActionPointCap ?? 0}
            </span>
            <span className="ml-1 font-mono text-body-sm text-muted">
              (+{data.nppActionPointRegen ?? 0}/turn)
            </span>
          </span>
        </div>
      </div>

      <div className="mb-4 rounded-lg border border-card-border bg-card-elevated/50 p-3 text-body-sm text-muted">
        State party leadership can manage same-party NPPs who call {stateName} home. Favorability
        and influence work is direct, while loyalty and cooperation requests get a modest local edge
        behind the scenes.
      </div>

      {error && <InfluencePanelError message={error} />}

      {data.canRequestElectionPositions && (
        <section className="mb-4 space-y-3 rounded-lg border border-card-border p-4">
          <h3 className="text-body-lg font-semibold">{t("title")}</h3>
          <p className="text-body-sm text-muted">{t("description")}</p>
          <div className="flex flex-wrap gap-2">
            <select
              aria-label={t("npp")}
              value={selectedNpp}
              onChange={(e) => setSelectedNpp(e.target.value)}
              className="rounded border border-card-border bg-card p-2 text-body"
            >
              <option value="">{t("chooseNpp")}</option>
              {data.npps.map((npp) => (
                <option key={npp.id} value={npp.id}>
                  {npp.name}
                </option>
              ))}
            </select>
            <select
              aria-label={t("race")}
              value={selectedRace}
              onChange={(e) => {
                setSelectedRace(e.target.value);
                setSelectedCandidate("");
              }}
              className="rounded border border-card-border bg-card p-2 text-body"
            >
              <option value="">{t("chooseRace")}</option>
              {data.electionRaces?.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
            <select
              aria-label={t("candidate")}
              value={selectedCandidate}
              onChange={(e) => setSelectedCandidate(e.target.value)}
              className="rounded border border-card-border bg-card p-2 text-body"
            >
              <option value="">{t("chooseCandidate")}</option>
              {race?.candidates.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.name}
                </option>
              ))}
            </select>
            <select
              aria-label={t("stance")}
              value={stance}
              onChange={(e) => setStance(e.target.value as typeof stance)}
              className="rounded border border-card-border bg-card p-2 text-body"
            >
              <option value="endorse_candidate">{t("support")}</option>
              <option value="oppose_candidate">{t("oppose")}</option>
            </select>
            <button
              type="button"
              disabled={
                requestBusy ||
                !selectedNpp ||
                !race ||
                !selectedCandidate ||
                data.nppActionPoints < 1
              }
              onClick={() => void submitPosition()}
              className="rounded-lg bg-primary px-3 py-2 text-body font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50"
            >
              {t("request")}
            </button>
          </div>
        </section>
      )}
      {data.npps.length === 0 ? (
        <div className="py-4 text-center text-muted">
          No same-party NPPs in {stateName} currently qualify for state party management.
        </div>
      ) : (
        <NppRosterPanel
          scope="state"
          initialNppId={searchParams?.get("npp")}
          initialState={searchParams?.get("state")}
          npps={rosterNpps}
          actions={data.actions}
          currency={currencyCode}
          onExecute={handleExecute}
        />
      )}
    </div>
  );
}
