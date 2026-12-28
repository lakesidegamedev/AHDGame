"use client";

import { apiErrorText } from "@/lib/errors/catalog";
import { useSearchParams } from "next/navigation";

import { useState, useEffect, useCallback, useMemo } from "react";
import Link from "next/link";
import { partyApiUrl } from "@/lib/urls";
import { INFLUENCE_QUEUE_BATCH_SIZE } from "@/lib/parties/influenceQueueLimits";
import { useToast } from "@/contexts/ToastContext";
import { type CountryId } from "@/lib/constants/countriesCore";
import { COUNTRY_CLIENT_CONFIGS } from "@/lib/constants/countryClientConfig";
import { formatLocalFunds } from "@/lib/actions";
import { useInfluencePanelState } from "./influence/useInfluencePanelState";
import {
  InfluencePanelLoading,
  InfluencePanelError,
  InfluenceResultMessage,
  InfluenceErrorMessage,
  CostAndChanceSummary,
} from "./influence/InfluencePanelShared";
import {
  useInfluenceQueue,
  InfluenceQueueDisplay,
  type QueueResult,
} from "./influence/InfluenceQueue";
import {
  getStatCapOverride,
  type ElectionContext,
  type CandidateContext,
  type NPPCandidacy,
  type NPPOption,
  type ActionOption,
} from "./influence/types";
import { UK_REGIONS } from "@/lib/countries/uk/data/ukRegionDirectory";
import { formatRaceRegion } from "@/lib/utils/raceLocationLabel";
import { buildRaceBuckets } from "./influence/raceBuckets";
import { getRelocationBlockReason } from "./influence/relocationBlockReason";
import { NppRosterPanel } from "./influence/NppRosterPanel";
import { sortByRegionLabel } from "@/lib/regionOptions";
import { formatScore } from "@/lib/ui/numbers";
import { toneText } from "@/lib/ui/tone";

/** Stat-management actions the at-a-glance roster handles (the rest stay in Advanced). */
const ROSTER_ACTION_TYPES: ActionOption["type"][] = [
  "boost_loyalty",
  "boost_favorability",
  "boost_influence",
  "reduce_stubbornness",
];

function formatStateName(stateId: string, countryId: CountryId): string {
  const ukRegion = UK_REGIONS.find((r) => r.id === stateId);
  if (ukRegion) return ukRegion.name;
  return formatRaceRegion(stateId, countryId);
}

function getStateDisplayName(
  stateId: string,
  countryId: CountryId,
  stateNames?: Record<string, string>
): string {
  return stateNames?.[stateId] ?? formatStateName(stateId, countryId);
}

function formatNationalNppStat(value: number) {
  return formatScore(value, 1);
}

interface InfluenceData {
  partyId: string;
  partyName: string;
  politicalStrength: number;
  treasury: number;
  nppActionPoints: number;
  nppActionPointCap: number;
  nppActionPointRegen: number;
  actions: ActionOption[];
  availableStates: string[];
  stateNames: Record<string, string>;
  targetStates: Array<{
    id: string;
    name: string;
    actionCost: number;
    fundCost: number;
    currentNPPs: number;
    maxSlots: number;
    full: boolean;
    /** False when the party has no presence in or next to this region. */
    inFrontier?: boolean;
  }>;
  nppsByState: Record<string, NPPOption[]>;
  context: {
    activeElections: ElectionContext[];
    nppCandidacies: NPPCandidacy[];
    candidates: CandidateContext[];
  };
}

interface NationalPartyInfluencePanelProps {
  partyId: string;
  partyColor: string;
  country: string;
  canExpelNpps?: boolean;
  onPartyRefresh?: () => void | Promise<void>;
}

export function NationalPartyInfluencePanel({
  partyId,
  partyColor,
  country,
  canExpelNpps,
  onPartyRefresh,
}: NationalPartyInfluencePanelProps) {
  const searchParams = useSearchParams();
  const { showToast } = useToast();
  const countryUpper = country.toUpperCase() as CountryId;
  const regionLabel = COUNTRY_CLIENT_CONFIGS[countryUpper]?.regionLabel ?? "State";
  const currencyCode = COUNTRY_CLIENT_CONFIGS[countryUpper]?.currencyCode ?? "USD";
  const regionLabelLower = regionLabel.toLowerCase();

  const [data, setData] = useState<InfluenceData | null>(null);
  const [selectedState, setSelectedState] = useState("");
  const [selectedRace, setSelectedRace] = useState("");
  const [selectedNPP, setSelectedNPP] = useState("");
  const {
    loading,
    setLoading,
    error,
    setError,
    selectedAction,
    setSelectedAction,
    selectedElection,
    setSelectedElection,
    selectedCandidate,
    setSelectedCandidate,
    selectedTargetState,
    setSelectedTargetState,
    executing,
    setExecuting,
    result,
    setResult,
  } = useInfluencePanelState();

  const {
    queue,
    results: queueResults,
    setResults: setQueueResults,
    addToQueue,
    removeFromQueue,
    clearQueue,
    getTotalCost,
  } = useInfluenceQueue();

  const fetchData = useCallback(
    async ({ background = false }: { background?: boolean } = {}) => {
      try {
        // Background refreshes (after an action) skip the full-panel loading swap so
        // the roster stays mounted and the NPP selection is preserved.
        if (!background) setLoading(true);
        setError("");
        const res = await fetch(`${partyApiUrl(country, partyId)}/influence`);
        if (res.ok) {
          setData(await res.json());
        } else if (res.status === 401 || res.status === 403) {
          setData(null);
        } else {
          const json = await res.json();
          setError(apiErrorText(json, "Failed to load influence options"));
        }
      } catch {
        setError("Network error");
      } finally {
        if (!background) setLoading(false);
      }
    },
    [country, partyId, setError, setLoading]
  );

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const racesInSelectedState = useMemo(() => {
    if (!selectedState || !data) return [];
    return buildRaceBuckets({
      state: selectedState,
      npps: data.nppsByState[selectedState] ?? [],
      activeElections: data.context.activeElections,
      nppCandidacies: data.context.nppCandidacies,
    });
  }, [selectedState, data]);

  const handleAddToQueue = () => {
    if (!selectedNPP || !selectedAction || !data) return;

    const actionConfig = data.actions.find((a) => a.type === selectedAction);
    const nppData = (data.nppsByState[selectedState] || []).find((n) => n.id === selectedNPP);
    if (!actionConfig || !nppData) return;
    const selectedTargetStateData = data.targetStates.find(
      (state) => state.id === selectedTargetState
    );

    let effectiveActionCost = actionConfig.actionCost;
    let effectiveFundCost = actionConfig.baseFundCost;
    let contextLabel = "";

    if (selectedAction === "relocate_state") {
      if (!selectedTargetStateData) {
        setError(`Please select a target ${regionLabelLower}`);
        return;
      }
      effectiveActionCost = selectedTargetStateData.actionCost;
      effectiveFundCost = selectedTargetStateData.fundCost;
      contextLabel = `to ${selectedTargetStateData.name}`;
    }

    if (selectedAction === "oppose_candidate" && (!selectedElection || !selectedCandidate)) {
      setError("Please select an election and candidate");
      return;
    }

    addToQueue({
      nppId: selectedNPP,
      nppName: nppData.name,
      influenceType: selectedAction,
      actionName: actionConfig.name,
      actionCost: effectiveActionCost,
      baseFundCost: effectiveFundCost,
      context: {
        electionId: selectedElection || undefined,
        candidateId: selectedCandidate || undefined,
        targetStateId: selectedTargetState || undefined,
      },
      contextLabel,
    });
    setError("");
  };

  const handleExecute = async () => {
    if (!selectedNPP || !selectedAction || !data) return;

    const actionConfig = data.actions.find((a) => a.type === selectedAction);
    if (!actionConfig) return;

    if (selectedAction === "oppose_candidate" && (!selectedElection || !selectedCandidate)) {
      setError("Please select an election and candidate");
      return;
    }
    if (selectedAction === "relocate_state" && !selectedTargetState) {
      setError(`Please select a target ${regionLabelLower}`);
      return;
    }

    setExecuting(true);
    setError("");
    setResult(null);

    try {
      const res = await fetch(`${partyApiUrl(country, partyId)}/influence`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          nppId: selectedNPP,
          influenceType: selectedAction,
          fundAmount: 0,
          context: {
            electionId: selectedElection || undefined,
            candidateId: selectedCandidate || undefined,
            targetStateId: selectedTargetState || undefined,
          },
        }),
      });

      const json = await res.json();
      if (res.ok) {
        setResult({
          success: json.success,
          message: json.message,
          outcome: json.outcome,
        });
        await fetchData({ background: true });
        await onPartyRefresh?.();
      } else {
        setError(apiErrorText(json, "Failed to execute influence"));
      }
    } catch {
      setError("Network error");
    } finally {
      setExecuting(false);
    }
  };

  const handleExecuteQueue = async () => {
    if (queue.length === 0 || !data) return;

    setExecuting(true);
    setError("");

    try {
      const res = await fetch(`${partyApiUrl(country, partyId)}/influence`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          queue: queue.map((item) => ({
            nppId: item.nppId,
            influenceType: item.influenceType,
            fundAmount: 0,
            context: item.context,
          })),
        }),
      });

      const json = await res.json();
      if (res.ok) {
        setQueueResults(json.results as QueueResult[]);
        await fetchData({ background: true });
        await onPartyRefresh?.();
      } else {
        setError(apiErrorText(json, "Failed to execute queue"));
      }
    } catch {
      setError("Network error");
    } finally {
      setExecuting(false);
    }
  };

  const handleStatExecute = async (nppId: string, type: ActionOption["type"], count = 1) => {
    if (count > 1)
      return handleStatBulk(
        Array.from({ length: count }, () => nppId),
        type
      );
    try {
      const res = await fetch(`${partyApiUrl(country, partyId)}/influence`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nppId, influenceType: type, fundAmount: 0, context: {} }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok) {
        if (json.message) showToast(json.message, json.success ? "success" : "info");
        await fetchData({ background: true });
        await onPartyRefresh?.();
        return { ok: true };
      }
      setError(apiErrorText(json, "Failed to execute influence"));
      return { ok: false };
    } catch {
      setError("Network error");
      return { ok: false };
    }
  };

  // Bulk roster runs go through the batch endpoint: one request per 20 NPPs
  // and one refresh at the end, instead of a request and two refreshes per NPP.
  const handleStatBulk = async (nppIds: string[], type: ActionOption["type"]) => {
    const results: QueueResult[] = [];
    let failure = "";
    try {
      for (let i = 0; i < nppIds.length; i += INFLUENCE_QUEUE_BATCH_SIZE) {
        const chunk = nppIds.slice(i, i + INFLUENCE_QUEUE_BATCH_SIZE);
        const res = await fetch(`${partyApiUrl(country, partyId)}/influence`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            queue: chunk.map((nppId) => ({
              nppId,
              influenceType: type,
              fundAmount: 0,
              context: {},
            })),
          }),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) {
          failure = apiErrorText(json, "Failed to execute influence");
          break;
        }
        const chunkResults = (json.results as QueueResult[] | undefined) ?? [];
        results.push(...chunkResults);
        // The server stops a batch at the first hard error (for example, out of
        // action points); later batches would fail the same way.
        const stopped = chunkResults.find((r) => r.outcome === "error");
        if (stopped) {
          failure = stopped.message;
          break;
        }
      }
    } catch {
      failure = "Network error";
    }
    const succeeded = results.filter((r) => r.success).length;
    if (results.length > 0) {
      showToast(
        `${succeeded} of ${nppIds.length} NPP actions succeeded`,
        succeeded === nppIds.length ? "success" : "info"
      );
      await fetchData({ background: true });
      await onPartyRefresh?.();
    }
    if (failure) setError(failure);
    return { ok: !failure };
  };

  const expelNpp = async (nppId: string): Promise<boolean> => {
    setError("");
    try {
      const response = await fetch(`${partyApiUrl(country, partyId)}/committee`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "expelNpp", nppId }),
      });
      const reply = await response.json();
      if (!response.ok) {
        setError(apiErrorText(reply, "Could not expel this politician."));
        return false;
      }
      showToast(`${reply.name} was expelled from the party.`, "success");
      setData(
        (current) =>
          current && {
            ...current,
            nppsByState: Object.fromEntries(
              Object.entries(current.nppsByState).map(([state, members]) => [
                state,
                members.filter((member) => member.id !== nppId),
              ])
            ),
          }
      );
      await fetchData({ background: true });
      await onPartyRefresh?.();
      return true;
    } catch {
      setError("Could not confirm the expulsion. Refresh before trying again.");
      return false;
    }
  };

  if (!loading && !data && !error) return null;
  if (loading) return <InfluencePanelLoading />;
  if (error && !data) return <InfluencePanelError message={error} />;
  if (!data) return null;

  const rosterNpps = Object.entries(data.nppsByState).flatMap(([st, list]) =>
    list.map((n) => ({ ...n, homeState: st }))
  );
  const rosterActions = data.actions.filter((a) => ROSTER_ACTION_TYPES.includes(a.type));

  const statesWithNPPs = sortByRegionLabel(Object.keys(data.nppsByState), (state) =>
    getStateDisplayName(state, countryUpper, data.stateNames)
  );
  const nppsInSelectedState = selectedRace
    ? (racesInSelectedState.find((r) => r.key === selectedRace)?.npps ?? [])
    : [];
  const selectedNPPData = nppsInSelectedState.find((n) => n.id === selectedNPP);
  const actionsForSelectedTarget: ActionOption[] = data.actions.map((action) => {
    const override = getStatCapOverride(action.type, selectedNPPData?.stats ?? null);
    return override ? { ...action, ...override } : action;
  });
  const selectedActionConfig = actionsForSelectedTarget.find((a) => a.type === selectedAction);
  const selectedTargetStateData = data.targetStates.find(
    (state) => state.id === selectedTargetState
  );
  const targetStateOptions =
    selectedNPPData && selectedState
      ? sortByRegionLabel(
          data.targetStates.filter((state) => state.id !== selectedState),
          (state) => state.name
        )
      : [];
  // A refused relocation used to look like a dead button: the picker disabled
  // full targets with no explanation. Name the wall before the click.
  const relocationBlockReason =
    selectedAction === "relocate_state"
      ? getRelocationBlockReason({
          targetOptions: targetStateOptions,
          selectedTargetId: selectedTargetState,
          regionLabelLower,
        })
      : null;
  const filteredCandidates = selectedElection
    ? data.context.candidates.filter((c) => c.electionId === selectedElection)
    : [];
  const electionsInState = selectedState
    ? data.context.activeElections.filter((e) => e.state === selectedState)
    : [];

  const totalActionCost =
    selectedAction === "relocate_state"
      ? selectedTargetStateData?.actionCost || 0
      : selectedActionConfig?.actionCost || 0;
  const totalFundCost =
    selectedAction === "relocate_state"
      ? selectedTargetStateData?.fundCost || 0
      : selectedActionConfig?.baseFundCost || 0;
  const estimatedChance = selectedNPPData?.estimatedChance ?? 0;
  const successLabel =
    selectedAction === "boost_favorability" ||
    selectedAction === "boost_influence" ||
    estimatedChance >= 50
      ? "Likely to Accept"
      : "Likely to Decline";

  const totalNPPs = Object.values(data.nppsByState).reduce((sum, npps) => sum + npps.length, 0);
  const queueTotalCost = getTotalCost();

  return (
    <div className="rounded-xl border border-card-border bg-card p-6 shadow-card">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-heading font-semibold text-foreground">National party NPP influence</h2>
        {(data.nppActionPointCap ?? 0) > 0 && (
          <div className="flex items-center gap-2 text-body-sm tabular-nums text-muted">
            <span>Action points:</span>
            <span className="font-semibold text-foreground">
              {data.nppActionPoints ?? 0} / {data.nppActionPointCap ?? 0}
            </span>
            <span>(+{data.nppActionPointRegen ?? 0}/turn)</span>
          </div>
        )}
      </div>

      <p className="mb-4 text-body-sm text-muted">
        Influence same-party NPPs in any {regionLabelLower} and coordinate relocations when the
        party needs to shift talent around the map.
      </p>

      {result && <InfluenceResultMessage result={result} />}
      {error && <InfluenceErrorMessage message={error} />}

      {totalNPPs === 0 ? (
        <div className="py-4 text-center text-muted">
          No same-party NPPs are currently available for national party management.
        </div>
      ) : (
        <>
          <NppRosterPanel
            scope="national"
            initialNppId={searchParams?.get("npp")}
            initialState={searchParams?.get("state")}
            npps={rosterNpps}
            actions={rosterActions}
            currency={currencyCode}
            onExecute={handleStatExecute}
            onExecuteBulk={handleStatBulk}
            onExpel={canExpelNpps ? expelNpp : undefined}
          />

          <details className="mt-4 rounded-lg border border-card-border">
            <summary className="cursor-pointer px-3 py-2 text-body font-medium text-muted">
              Advanced actions: relocate, oppose a candidate, or queue
            </summary>
            <div className="space-y-1 p-3">
              <div className="mb-4">
                <label className="mb-2 block text-body font-medium">Select {regionLabel}</label>
                <select
                  aria-label="Advanced: select state"
                  value={selectedState}
                  onChange={(e) => {
                    setSelectedState(e.target.value);
                    setSelectedRace("");
                    setSelectedNPP("");
                    setSelectedAction(null);
                    setSelectedElection("");
                    setSelectedCandidate("");
                    setSelectedTargetState("");
                  }}
                  className="w-full rounded-lg border border-card-border bg-card px-3 py-2 text-body"
                >
                  <option value="">-- Select a {regionLabelLower} --</option>
                  {statesWithNPPs.map((state) => (
                    <option key={state} value={state}>
                      {getStateDisplayName(state, countryUpper, data.stateNames)} (
                      {data.nppsByState[state].length} NPP
                      {data.nppsByState[state].length !== 1 ? "s" : ""})
                    </option>
                  ))}
                </select>
              </div>

              {selectedState && racesInSelectedState.length > 0 && (
                <div className="mb-4">
                  <label className="mb-2 block text-body font-medium">Select race</label>
                  <select
                    aria-label="Advanced: select race"
                    value={selectedRace}
                    onChange={(e) => {
                      setSelectedRace(e.target.value);
                      setSelectedNPP("");
                      setSelectedAction(null);
                      setSelectedElection("");
                      setSelectedCandidate("");
                      setSelectedTargetState("");
                    }}
                    className="w-full rounded-lg border border-card-border bg-card px-3 py-2 text-body"
                  >
                    <option value="">-- Select a race --</option>
                    {racesInSelectedState.map((race) => (
                      <option key={race.key} value={race.key}>
                        {race.label} ({race.npps.length} NPP{race.npps.length !== 1 ? "s" : ""})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {selectedState && selectedRace && nppsInSelectedState.length > 0 && (
                <>
                  <div className="mb-4">
                    <label className="mb-2 block text-body font-medium">
                      Select NPP to influence
                    </label>
                    <select
                      aria-label="Advanced: select NPP"
                      value={selectedNPP}
                      onChange={(e) => {
                        setSelectedNPP(e.target.value);
                        setSelectedAction(null);
                        setSelectedElection("");
                        setSelectedCandidate("");
                        setSelectedTargetState("");
                      }}
                      className="w-full rounded-lg border border-card-border bg-card px-3 py-2 text-body"
                    >
                      <option value="">-- Select an NPP --</option>
                      {nppsInSelectedState.map((npp) => (
                        <option key={npp.id} value={npp.id}>
                          {npp.name} ({npp.party})
                        </option>
                      ))}
                    </select>
                  </div>

                  {selectedNPP && selectedNPPData && (
                    <>
                      <div className="mb-4 rounded-lg bg-background p-4 text-body">
                        <div className="mb-3 flex items-center justify-between">
                          <Link
                            href={`/politicians/npp/${selectedNPP}`}
                            className="font-medium text-primary hover:underline"
                          >
                            {selectedNPPData.name}
                          </Link>
                          <span
                            className={
                              selectedNPPData.party === partyId ? toneText("gain") : "text-muted"
                            }
                          >
                            {selectedNPPData.party === partyId
                              ? "Same party"
                              : selectedNPPData.party}
                          </span>
                        </div>
                        {selectedNPPData.stats && (
                          <div className="grid grid-cols-2 gap-3 border-t border-card-border pt-3 sm:grid-cols-3">
                            <div className="flex flex-col">
                              <span className="text-body-sm text-muted">Favorability</span>
                              <span className="font-medium">
                                {formatNationalNppStat(selectedNPPData.stats.favorability)}/100
                              </span>
                            </div>
                            <div className="flex flex-col">
                              <span className="text-body-sm text-muted">Political influence</span>
                              <span className="font-medium">
                                {formatNationalNppStat(selectedNPPData.stats.politicalInfluence)}
                                /100
                              </span>
                            </div>
                            <div className="flex flex-col">
                              <span className="text-body-sm text-muted">Loyalty</span>
                              <span className="font-medium">
                                {formatNationalNppStat(selectedNPPData.stats.loyalty)}/100
                              </span>
                            </div>
                            <div className="flex flex-col">
                              <span className="text-body-sm text-muted">Ambition</span>
                              <span className="font-medium">
                                {formatNationalNppStat(selectedNPPData.stats.ambition)}/100
                              </span>
                            </div>
                            <div className="flex flex-col">
                              <span className="text-body-sm text-muted">Stubbornness</span>
                              <span className="font-medium">
                                {formatNationalNppStat(selectedNPPData.stats.stubbornness)}/100
                              </span>
                            </div>
                          </div>
                        )}
                      </div>

                      <div className="mb-4">
                        <label className="mb-2 block text-body font-medium">Select action</label>
                        <div className="grid gap-2 sm:grid-cols-2">
                          {actionsForSelectedTarget.map((action) => (
                            <button
                              key={action.type}
                              onClick={() => {
                                setSelectedAction(action.type);
                                setSelectedElection("");
                                setSelectedCandidate("");
                                setSelectedTargetState("");
                              }}
                              disabled={!action.available}
                              className={`rounded-lg border p-3 text-left transition-colors ${
                                selectedAction === action.type
                                  ? "border-primary bg-primary/20"
                                  : action.available
                                    ? "border-card-border bg-card hover:border-primary/50"
                                    : "cursor-not-allowed border-card-border bg-card/50 opacity-50"
                              }`}
                            >
                              <div className="font-medium">{action.name}</div>
                              <div className="mt-1 text-body-sm text-muted">
                                {action.description}
                              </div>
                              <div className="mt-2 flex items-center gap-3 text-body-sm">
                                <span>{action.actionCost} AP</span>
                                {action.baseFundCost > 0 && (
                                  <span className={toneText("gain")}>
                                    {formatLocalFunds(action.baseFundCost, currencyCode)}
                                  </span>
                                )}
                              </div>
                              {!action.available && action.unavailableReason && (
                                <div className={`mt-2 text-body-sm ${toneText("loss")}`}>
                                  {action.unavailableReason}
                                </div>
                              )}
                            </button>
                          ))}
                        </div>
                      </div>

                      {selectedAction && selectedActionConfig && (
                        <div className="space-y-4 border-t border-card-border pt-4">
                          {selectedAction === "oppose_candidate" && (
                            <div>
                              <label className="mb-2 block text-body font-medium">
                                Select election
                              </label>
                              <select
                                value={selectedElection}
                                onChange={(e) => {
                                  setSelectedElection(e.target.value);
                                  setSelectedCandidate("");
                                }}
                                className="w-full rounded-lg border border-card-border bg-card px-3 py-2 text-body"
                              >
                                <option value="">-- Select an election --</option>
                                {electionsInState.map((election) => (
                                  <option key={election.id} value={election.id}>
                                    {election.label}
                                  </option>
                                ))}
                              </select>
                              {electionsInState.length === 0 && (
                                <p className="mt-1 text-body-sm text-muted">
                                  No active elections in{" "}
                                  {getStateDisplayName(
                                    selectedState,
                                    countryUpper,
                                    data.stateNames
                                  )}
                                </p>
                              )}
                            </div>
                          )}

                          {selectedAction === "oppose_candidate" && selectedElection && (
                            <div>
                              <label className="mb-2 block text-body font-medium">
                                Select candidate
                              </label>
                              <select
                                value={selectedCandidate}
                                onChange={(e) => setSelectedCandidate(e.target.value)}
                                className="w-full rounded-lg border border-card-border bg-card px-3 py-2 text-body"
                              >
                                <option value="">-- Select a candidate --</option>
                                {(() => {
                                  const byParty = new Map<string, typeof filteredCandidates>();
                                  for (const c of filteredCandidates) {
                                    const parties = byParty.get(c.party) ?? [];
                                    parties.push(c);
                                    byParty.set(c.party, parties);
                                  }
                                  return Array.from(byParty.entries()).map(
                                    ([partyKey, candidates]) => (
                                      <optgroup
                                        key={partyKey}
                                        label={partyKey.charAt(0).toUpperCase() + partyKey.slice(1)}
                                      >
                                        {candidates.map((candidate) => (
                                          <option key={candidate.id} value={candidate.id}>
                                            {candidate.name}
                                            {candidate.isNPP ? " [NPP]" : ""}
                                          </option>
                                        ))}
                                      </optgroup>
                                    )
                                  );
                                })()}
                              </select>
                            </div>
                          )}

                          {selectedAction === "relocate_state" && (
                            <div>
                              <label className="mb-2 block text-body font-medium">
                                Select target {regionLabel}
                              </label>
                              <select
                                value={selectedTargetState}
                                onChange={(e) => {
                                  setSelectedTargetState(e.target.value);
                                }}
                                className="w-full rounded-lg border border-card-border bg-card px-3 py-2 text-body"
                              >
                                <option value="">-- Select a target {regionLabelLower} --</option>
                                {targetStateOptions.map((state) => (
                                  <option
                                    key={state.id}
                                    value={state.id}
                                    disabled={state.full || state.inFrontier === false}
                                  >
                                    {state.name} ({state.actionCost} AP)
                                    {state.inFrontier === false
                                      ? ": out of reach"
                                      : state.full
                                        ? `: full (${state.currentNPPs}/${state.maxSlots})`
                                        : ""}
                                  </option>
                                ))}
                              </select>
                              {targetStateOptions.length === 0 && (
                                <p className="mt-1 text-body-sm text-muted">
                                  No alternate {regionLabelLower}s are available for this relocation
                                  request.
                                </p>
                              )}
                              {relocationBlockReason && (
                                <p
                                  role="status"
                                  className="mt-2 rounded-lg border border-warning/40 bg-warning/10 p-2 text-body-sm text-warning"
                                >
                                  {relocationBlockReason}
                                </p>
                              )}
                            </div>
                          )}

                          <CostAndChanceSummary
                            actionCost={totalActionCost}
                            fundCost={totalFundCost}
                            currency={currencyCode}
                            estimatedChance={estimatedChance}
                            successLabel={successLabel}
                          />

                          <div className="flex gap-2">
                            <button
                              onClick={handleExecute}
                              disabled={
                                executing ||
                                !selectedActionConfig.available ||
                                (data.nppActionPoints ?? 0) < totalActionCost ||
                                data.treasury < totalFundCost ||
                                (selectedAction === "oppose_candidate" &&
                                  (!selectedElection || !selectedCandidate)) ||
                                (selectedAction === "relocate_state" &&
                                  (!selectedTargetState || relocationBlockReason !== null))
                              }
                              className="flex-1 rounded-lg bg-primary py-2 text-body font-medium text-primary-foreground transition-colors hover:bg-primary-dark disabled:opacity-50"
                            >
                              {executing ? "Attempting..." : "Execute now"}
                            </button>
                            <button
                              onClick={handleAddToQueue}
                              disabled={
                                !selectedActionConfig.available ||
                                (selectedAction === "oppose_candidate" &&
                                  (!selectedElection || !selectedCandidate)) ||
                                (selectedAction === "relocate_state" &&
                                  (!selectedTargetState || relocationBlockReason !== null))
                              }
                              className="flex-1 rounded-lg border border-card-border bg-card py-2 text-body font-medium transition-colors hover:bg-card-muted disabled:opacity-50"
                            >
                              Add to queue
                            </button>
                          </div>
                        </div>
                      )}
                    </>
                  )}
                </>
              )}

              <InfluenceQueueDisplay
                queue={queue}
                results={queueResults}
                onRemove={removeFromQueue}
                onClear={clearQueue}
                onExecute={handleExecuteQueue}
                executing={executing}
                totalActions={queueTotalCost.actions}
                totalFunds={queueTotalCost.funds}
                availableActions={data.nppActionPoints ?? 0}
                availableFunds={data.treasury ?? 0}
                currency={currencyCode}
                partyColor={partyColor}
              />
            </div>
          </details>
        </>
      )}
    </div>
  );
}
