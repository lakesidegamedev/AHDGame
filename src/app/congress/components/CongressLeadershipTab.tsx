"use client";

import { apiErrorText, parseErrorBody } from "@/lib/errors/catalog";
import { useState, useEffect, useCallback, useRef } from "react";
import { SenateExpulsionPanel } from "./SenateExpulsionPanel";
import { SpeakerSection } from "./SpeakerSection";
import { AssignLeaderModal } from "./AssignLeaderModal";
import { HouseLeadershipRoleSection, SenateLeadershipRoleSection } from "./LeadershipRoleSection";
import {
  HouseLeadershipByPartyGrid,
  SenateLeadershipByPartyGrid,
  type LeaderDisplay,
} from "./LeadershipByPartyGrid";
import type {
  SpeakerResponse,
  CongressMembersResponse,
  SenateLeadershipResponse,
  HouseLeadershipResponse,
} from "@/lib/congress/types";
import type { ChamberTab } from "./CongressConstants";
import type { CountryId } from "@/lib/constants/countriesCore";
import { COUNTRY_CLIENT_CONFIGS } from "@/lib/constants/countryClientConfig";
import { CardSkeleton, ListRowSkeleton } from "@/components/ui/loading-skeletons";
import { Skeleton } from "@/components/ui/Skeleton";
import { WhipTabs } from "@/components/party/WhipTabs";

type SenateLeadershipRole =
  "pro_tempore" | "majority_leader" | "minority_leader" | "majority_whip" | "minority_whip";

type Assignment = { role: string; chamber: "house" | "senate" };
type AssignableMember = {
  id: string;
  name: string;
  state: string;
  party: string;
  partyName?: string;
};

async function loadCongressJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, signal ? { signal } : undefined);
  if (!res.ok) throw new Error("Congress request failed");
  const body: T | null = await res.json();
  if (body === null) throw new Error("Missing Congress response data");
  return body;
}

export function CongressLeadershipTab({
  activeTab,
  countryId,
}: {
  activeTab: ChamberTab;
  countryId: CountryId;
}) {
  const [data, setData] = useState<SpeakerResponse | null>(null);
  const [houseLeadData, setHouseLeadData] = useState<HouseLeadershipResponse | null>(null);
  const [senateData, setSenateData] = useState<SenateLeadershipResponse | null>(null);
  const [leaders, setLeaders] = useState<LeaderDisplay[]>([]);
  const [leadersAdmin, setLeadersAdmin] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [declaring, setDeclaring] = useState(false);
  const [senateDeclaring, setSenateDeclaring] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [assignment, setAssignment] = useState<Assignment | null>(null);
  const [chamberMembers, setChamberMembers] = useState<AssignableMember[]>([]);
  const [membersStatus, setMembersStatus] = useState<"loading" | "ready" | "error">("loading");
  const membersRequest = useRef<AbortController | null>(null);
  const [assignCharacterId, setAssignCharacterId] = useState("");
  const [assignLoading, setAssignLoading] = useState(false);
  const [assignError, setAssignError] = useState("");

  const fetchData = useCallback(async () => {
    try {
      const results = await Promise.allSettled([
        loadCongressJson<SpeakerResponse>("/api/congress/speaker").then(setData),
        loadCongressJson<HouseLeadershipResponse>("/api/congress/house-leadership").then(
          setHouseLeadData
        ),
        loadCongressJson<SenateLeadershipResponse>("/api/congress/senate-leadership").then(
          setSenateData
        ),
        loadCongressJson<{ leaders?: LeaderDisplay[]; isAdmin?: boolean }>(
          "/api/congress/leaders"
        ).then(({ leaders, isAdmin }) => {
          setLeaders(leaders ?? []);
          setLeadersAdmin(isAdmin ?? false);
        }),
      ]);
      setLoadError(results.some((result) => result.status === "rejected"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  useEffect(() => () => membersRequest.current?.abort(), []);

  // Viewer's own party, so the Whip Room can be used here instead of
  // navigating away. Both whip panels self-gate on `canWhip`, so rendering for
  // any party member is safe; non-chairs see actions disabled.
  const [viewerParty, setViewerParty] = useState<{ id: string; color: string } | null>(null);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const meRes = await fetch("/api/character/me");
        if (!meRes.ok) return;
        const me = await meRes.json();
        const partyId: string | null = me?.character?.party ?? null;
        if (!partyId || partyId === "independent") return;
        if (me?.character?.countryId !== countryId) return;
        const partiesRes = await fetch(`/api/country/${countryId.toLowerCase()}/parties`);
        if (!partiesRes.ok) return;
        const parties = await partiesRes.json();
        const list: Array<{ sequentialId: number; color?: string }> = Array.isArray(parties)
          ? parties
          : (parties?.parties ?? []);
        const mine = list.find((p) => String(p.sequentialId) === partyId);
        if (!cancelled) setViewerParty({ id: partyId, color: mine?.color ?? "#6b7280" });
      } catch {
        // Non-fatal: the Whip Room section just stays hidden.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [countryId]);

  async function apiPost(url: string, body: Record<string, unknown>) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const payload: unknown = await res.json();
    if (!payload || typeof payload !== "object") throw new Error("Missing Congress response data");
    return { ok: res.ok, payload };
  }

  async function performLeadershipAction(url: string, body: Record<string, unknown>) {
    const failure = "Could not update Congress leadership.";
    setError("");
    setMessage("");
    try {
      const result = await apiPost(url, body);
      if (!result.ok) {
        setError(apiErrorText(result.payload, failure));
        return;
      }
      setMessage(parseErrorBody(result.payload).message ?? "");
      await fetchData();
    } catch {
      setError(failure);
    }
  }

  async function handleSpeakerAction(
    action: string,
    nominationId?: string,
    vacateVote?: "for" | "against"
  ): Promise<void> {
    const body: Record<string, unknown> = { action };
    if (nominationId) body.nominationId = nominationId;
    if (vacateVote) body.vacateVote = vacateVote;
    await performLeadershipAction("/api/congress/speaker", body);
  }

  async function handleSenateLeadershipAction(
    role: SenateLeadershipRole,
    action: string,
    nominationId?: string
  ): Promise<void> {
    const body: Record<string, unknown> = { action, role };
    if (nominationId) body.nominationId = nominationId;
    await performLeadershipAction("/api/congress/senate-leadership", body);
  }

  async function handleHouseLeadAction(
    role: "majority_leader" | "minority_leader" | "majority_whip" | "minority_whip",
    action: string,
    nominationId?: string
  ): Promise<void> {
    const body: Record<string, unknown> = { action, role };
    if (nominationId) body.nominationId = nominationId;
    await performLeadershipAction("/api/congress/house-leadership", body);
  }

  async function loadChamberMembers({ role, chamber }: Assignment) {
    membersRequest.current?.abort();
    const controller = new AbortController();
    membersRequest.current = controller;
    setMembersStatus("loading");
    setChamberMembers([]);
    setAssignCharacterId("");
    try {
      const { members } = await loadCongressJson<CongressMembersResponse>(
        `/api/country/${countryId.toLowerCase()}/congress/members?chamber=${chamber}`,
        controller.signal
      );
      if (controller.signal.aborted) return;
      let list: AssignableMember[] = members.flatMap((member) =>
        member.characterId
          ? [
              {
                id: member.characterId,
                name: member.characterName,
                state: member.state,
                party: member.party,
                partyName: member.partyName,
              },
            ]
          : []
      );
      if (role === "majority_leader_house") {
        list = list.filter(
          (member: AssignableMember) => member.party === (data?.majorityParty ?? "")
        );
      }
      if (role === "majority_leader_senate") {
        list = list.filter(
          (member: AssignableMember) =>
            member.party === (senateData?.senateComposition?.[0]?.party ?? "")
        );
      }
      setChamberMembers(list);
      setMembersStatus("ready");
    } catch {
      if (!controller.signal.aborted) setMembersStatus("error");
    } finally {
      if (membersRequest.current === controller) membersRequest.current = null;
    }
  }

  function openAssign(role: string, chamber: Assignment["chamber"]) {
    if (assignLoading) return;
    const next = { role, chamber };
    setAssignment(next);
    setAssignError("");
    void loadChamberMembers(next);
  }

  function closeAssign() {
    membersRequest.current?.abort();
    setAssignment(null);
  }

  async function submitAssign() {
    if (!assignment || !assignCharacterId || assignLoading) return;
    const failure = "Could not assign this leader.";
    setError("");
    setMessage("");
    setAssignError("");
    setAssignLoading(true);
    try {
      const result = await apiPost("/api/congress/leaders", {
        role: assignment.role,
        characterId: assignCharacterId,
      });
      if (result.ok) {
        setMessage(parseErrorBody(result.payload).message ?? "");
        closeAssign();
        await fetchData();
      } else {
        setAssignError(apiErrorText(result.payload, failure));
      }
    } catch {
      setAssignError(failure);
    } finally {
      setAssignLoading(false);
    }
  }

  function clearRole(role: string) {
    return performLeadershipAction("/api/congress/leaders", {
      role,
      characterId: null,
    });
  }

  const chamberLeaders = leaders.filter((l) => l.chamber === activeTab);

  if (loading)
    return (
      <div className="min-h-[32rem] space-y-5">
        {Array.from({ length: 3 }).map((_, i) => (
          <CardSkeleton key={i}>
            <Skeleton className="h-5 w-40 mb-4" />
            <ListRowSkeleton withBadge />
            <ListRowSkeleton withBadge />
          </CardSkeleton>
        ))}
      </div>
    );

  return (
    <div className="space-y-5">
      {message && (
        <div className="rounded-lg bg-success/10 border border-success/30 px-4 py-3 text-body text-success">
          {message}
        </div>
      )}
      {error && (
        <div
          role="alert"
          className="rounded-lg bg-error/10 border border-error/30 px-4 py-3 text-body text-error"
        >
          {error}
        </div>
      )}
      {loadError && (
        <div className="rounded-lg bg-error/10 border border-error/30 px-4 py-3 text-body text-error">
          <p role="alert">Could not load all Congress leadership information.</p>
          <button
            type="button"
            className="mt-2 underline"
            onClick={() => {
              setLoading(true);
              void fetchData();
            }}
          >
            Retry
          </button>
        </div>
      )}

      {activeTab === "house" ? (
        <>
          <SpeakerSection
            data={data}
            leadersAdmin={leadersAdmin}
            declaring={declaring}
            countryId={countryId}
            onDeclare={async () => {
              setDeclaring(true);
              try {
                await handleSpeakerAction("declare");
              } finally {
                setDeclaring(false);
              }
            }}
            onWithdraw={() => handleSpeakerAction("withdraw")}
            onVote={(id) => handleSpeakerAction("vote", id)}
            onStartElection={() => handleSpeakerAction("start_election")}
            onForceEnd={() => handleSpeakerAction("force_end")}
            onReset={() => handleSpeakerAction("reset_election")}
            onFileVacate={() => handleSpeakerAction("file_vacate_motion")}
            onVacateVote={(vote) => handleSpeakerAction("vote_vacate_motion", undefined, vote)}
          />

          <HouseLeadershipRoleSection
            title="Majority leader"
            electionState={houseLeadData?.majorityLeader}
            isMember={houseLeadData?.majorityLeader?.isMember ?? false}
            leadersAdmin={leadersAdmin}
            countryId={countryId}
            onStartElection={() => handleHouseLeadAction("majority_leader", "start_election")}
            onForceEnd={() => handleHouseLeadAction("majority_leader", "force_end")}
            onReset={() => handleHouseLeadAction("majority_leader", "reset_election")}
            onVote={(id) => handleHouseLeadAction("majority_leader", "vote", id)}
            onWithdraw={() => handleHouseLeadAction("majority_leader", "withdraw")}
            onDeclare={() => handleHouseLeadAction("majority_leader", "declare")}
          />
          <HouseLeadershipRoleSection
            title="Minority leader"
            electionState={houseLeadData?.minorityLeader}
            isMember={houseLeadData?.minorityLeader?.isMember ?? false}
            leadersAdmin={leadersAdmin}
            countryId={countryId}
            onStartElection={() => handleHouseLeadAction("minority_leader", "start_election")}
            onForceEnd={() => handleHouseLeadAction("minority_leader", "force_end")}
            onReset={() => handleHouseLeadAction("minority_leader", "reset_election")}
            onVote={(id) => handleHouseLeadAction("minority_leader", "vote", id)}
            onWithdraw={() => handleHouseLeadAction("minority_leader", "withdraw")}
            onDeclare={() => handleHouseLeadAction("minority_leader", "declare")}
          />
          <HouseLeadershipRoleSection
            title="Majority whip"
            electionState={houseLeadData?.majorityWhip}
            isMember={houseLeadData?.majorityWhip?.isMember ?? false}
            leadersAdmin={leadersAdmin}
            countryId={countryId}
            onStartElection={() => handleHouseLeadAction("majority_whip", "start_election")}
            onForceEnd={() => handleHouseLeadAction("majority_whip", "force_end")}
            onReset={() => handleHouseLeadAction("majority_whip", "reset_election")}
            onVote={(id) => handleHouseLeadAction("majority_whip", "vote", id)}
            onWithdraw={() => handleHouseLeadAction("majority_whip", "withdraw")}
            onDeclare={() => handleHouseLeadAction("majority_whip", "declare")}
          />
          <HouseLeadershipRoleSection
            title="Minority whip"
            electionState={houseLeadData?.minorityWhip}
            isMember={houseLeadData?.minorityWhip?.isMember ?? false}
            leadersAdmin={leadersAdmin}
            countryId={countryId}
            onStartElection={() => handleHouseLeadAction("minority_whip", "start_election")}
            onForceEnd={() => handleHouseLeadAction("minority_whip", "force_end")}
            onReset={() => handleHouseLeadAction("minority_whip", "reset_election")}
            onVote={(id) => handleHouseLeadAction("minority_whip", "vote", id)}
            onWithdraw={() => handleHouseLeadAction("minority_whip", "withdraw")}
            onDeclare={() => handleHouseLeadAction("minority_whip", "declare")}
          />

          <HouseLeadershipByPartyGrid
            chamberLeaders={chamberLeaders}
            data={data}
            leadersAdmin={leadersAdmin}
            onAssign={(role) => openAssign(role, "house")}
            onClear={clearRole}
          />
        </>
      ) : (
        <>
          {countryId === COUNTRY_CLIENT_CONFIGS.US.id && <SenateExpulsionPanel />}
          <SenateLeadershipRoleSection
            title="President pro tempore"
            electionState={senateData?.proTempore}
            isMember={senateData?.isMember ?? false}
            leadersAdmin={leadersAdmin}
            countryId={countryId}
            onStartElection={() => handleSenateLeadershipAction("pro_tempore", "start_election")}
            onForceEnd={() => handleSenateLeadershipAction("pro_tempore", "force_end")}
            onReset={() => handleSenateLeadershipAction("pro_tempore", "reset_election")}
            onVote={(id) => handleSenateLeadershipAction("pro_tempore", "vote", id)}
            onWithdraw={() => handleSenateLeadershipAction("pro_tempore", "withdraw")}
            onDeclare={async () => {
              setSenateDeclaring(true);
              try {
                await handleSenateLeadershipAction("pro_tempore", "declare");
              } finally {
                setSenateDeclaring(false);
              }
            }}
            declaring={senateDeclaring}
          />
          <SenateLeadershipRoleSection
            title="Majority leader"
            electionState={senateData?.majorityLeader}
            isMember={senateData?.isMember ?? false}
            leadersAdmin={leadersAdmin}
            countryId={countryId}
            onStartElection={() =>
              handleSenateLeadershipAction("majority_leader", "start_election")
            }
            onForceEnd={() => handleSenateLeadershipAction("majority_leader", "force_end")}
            onReset={() => handleSenateLeadershipAction("majority_leader", "reset_election")}
            onVote={(id) => handleSenateLeadershipAction("majority_leader", "vote", id)}
            onWithdraw={() => handleSenateLeadershipAction("majority_leader", "withdraw")}
            onDeclare={() => handleSenateLeadershipAction("majority_leader", "declare")}
          />
          <SenateLeadershipRoleSection
            title="Minority leader"
            electionState={senateData?.minorityLeader}
            isMember={senateData?.isMember ?? false}
            leadersAdmin={leadersAdmin}
            countryId={countryId}
            onStartElection={() =>
              handleSenateLeadershipAction("minority_leader", "start_election")
            }
            onForceEnd={() => handleSenateLeadershipAction("minority_leader", "force_end")}
            onReset={() => handleSenateLeadershipAction("minority_leader", "reset_election")}
            onVote={(id) => handleSenateLeadershipAction("minority_leader", "vote", id)}
            onWithdraw={() => handleSenateLeadershipAction("minority_leader", "withdraw")}
            onDeclare={() => handleSenateLeadershipAction("minority_leader", "declare")}
          />
          <SenateLeadershipRoleSection
            title="Majority whip"
            electionState={senateData?.majorityWhip}
            isMember={senateData?.isMember ?? false}
            leadersAdmin={leadersAdmin}
            countryId={countryId}
            onStartElection={() => handleSenateLeadershipAction("majority_whip", "start_election")}
            onForceEnd={() => handleSenateLeadershipAction("majority_whip", "force_end")}
            onReset={() => handleSenateLeadershipAction("majority_whip", "reset_election")}
            onVote={(id) => handleSenateLeadershipAction("majority_whip", "vote", id)}
            onWithdraw={() => handleSenateLeadershipAction("majority_whip", "withdraw")}
            onDeclare={() => handleSenateLeadershipAction("majority_whip", "declare")}
          />
          <SenateLeadershipRoleSection
            title="Minority whip"
            electionState={senateData?.minorityWhip}
            isMember={senateData?.isMember ?? false}
            leadersAdmin={leadersAdmin}
            countryId={countryId}
            onStartElection={() => handleSenateLeadershipAction("minority_whip", "start_election")}
            onForceEnd={() => handleSenateLeadershipAction("minority_whip", "force_end")}
            onReset={() => handleSenateLeadershipAction("minority_whip", "reset_election")}
            onVote={(id) => handleSenateLeadershipAction("minority_whip", "vote", id)}
            onWithdraw={() => handleSenateLeadershipAction("minority_whip", "withdraw")}
            onDeclare={() => handleSenateLeadershipAction("minority_whip", "declare")}
          />

          {senateData?.senateComposition && senateData.senateComposition.length > 0 && (
            <SenateLeadershipByPartyGrid
              chamberLeaders={chamberLeaders}
              senateData={senateData}
              leadersAdmin={leadersAdmin}
              onAssign={(role) => openAssign(role, "senate")}
              onClear={clearRole}
            />
          )}
        </>
      )}

      {viewerParty && (
        <section className="mt-6 rounded-lg border border-card-border bg-card p-4">
          <h3 className="text-body-lg font-semibold mb-1">Whip room</h3>
          <p className="text-body-sm text-muted mb-3">
            Whip your party on the leadership elections above without leaving this page.
          </p>
          <WhipTabs
            showPlayerTab
            isNational
            countryId={countryId}
            partyId={viewerParty.id}
            partyColor={viewerParty.color}
          />
        </section>
      )}

      <AssignLeaderModal
        assigningRole={assignment?.role ?? null}
        roleLabel={
          chamberLeaders.find((l) => l.role === assignment?.role)?.label ?? assignment?.role ?? ""
        }
        chamberMembers={chamberMembers}
        membersStatus={membersStatus}
        assignCharacterId={assignCharacterId}
        assignLoading={assignLoading}
        assignError={assignError}
        onRetryMembers={() => assignment && void loadChamberMembers(assignment)}
        onCharacterChange={setAssignCharacterId}
        onCancel={closeAssign}
        onSubmit={submitAssign}
      />
    </div>
  );
}
