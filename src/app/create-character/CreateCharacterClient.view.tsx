"use client";
import type { ReactNode } from "react";
import Link from "next/link";
import Image from "next/image";
import { Check, LayoutList, Shuffle, Sparkles, Users } from "lucide-react";
import type { CreateCharacterClientViewContext } from "./CreateCharacterClient";

import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { Skeleton } from "@/components/ui/Skeleton";
import { formatCount } from "@/lib/ui/numbers";

import { bypassNextImageOptimization } from "@/lib/images/bypassImageOptimization";
import { ideologyLabel } from "@/lib/registration/alignment";
import { getEconomicPositionName, getSocialPositionName } from "@/lib/utils/politics";
import type { CountryId } from "@/lib/constants/countriesCore";

import { DiscordLinkSection } from "./DiscordLinkSection";
import { StatPointAllocator } from "@/components/stats/StatPointAllocator";
import { STAT_FREE_POINTS, STAT_MIN } from "@/lib/stats/statsConstants";
import { ChipGroup, FieldCaption, StepPanel } from "./creatorPrimitives";
import { CompassPicker } from "./CompassPicker";
import { CompassLegend } from "./CompassLegend";
import { HomeStatePicker } from "./HomeStatePicker";
import { PartyPicker } from "./PartyPicker";
import { CandidateFile } from "./CandidateFile";
import { CountryLimitNotice } from "./CountryLimitNotice";
import { OnePartyStateNotice } from "./OnePartyStateNotice";

import { buildConversationSteps, type ConversationStepId } from "./conversationSteps";
import { ConversationShell } from "./ConversationShell";

import { writeCreateCharacterDraft } from "./createCharacterDraft";

function countryHeroUrl(id: string | null | undefined): string {
  switch (id?.toLowerCase()) {
    case "us":
      return "/static/heroes/countries/us.webp";
    case "uk":
      return "/static/heroes/countries/uk.webp";
    case "de":
      return "/static/heroes/countries/de.webp";
    case "jp":
      return "/static/heroes/countries/jp.webp";
    case "cn":
      return "/static/heroes/countries/cn.webp";
    case "ru":
      return "/static/heroes/countries/ru.webp";
    case "fr":
      return "/static/heroes/countries/fr.webp";
    case "br":
      return "/static/heroes/countries/br.webp";
    case "in":
      return "/static/heroes/countries/in.webp";
    case "au":
      return "/static/heroes/countries/au.webp";
    case "ukr":
      return "/static/heroes/countries/ukr.webp";
    case "kr":
      return "/static/heroes/countries/kr.webp";
    case "tw":
      return "/static/heroes/countries/tw.webp";
    case "sa":
      return "/static/heroes/countries/sa.webp";
    case "ir":
      return "/static/heroes/countries/ir.webp";
    case "tr":
      return "/static/heroes/countries/tr.webp";
    case "it":
      return "/static/heroes/countries/it.webp";
    case "ng":
      return "/static/heroes/countries/ng.webp";
    case "mx":
      return "/static/heroes/countries/mx.webp";
    case "za":
      return "/static/heroes/countries/za.webp";
    default:
      return "/static/actions/2027/hero.webp";
  }
}

export function renderCreateCharacterClientView(
  context: CreateCharacterClientViewContext
): ReactNode {
  const {
    AxisStepper,
    authChecked,
    authUnavailable,
    backgroundComplete,
    chatMode,
    chatProgress,
    closest,
    communityParties,
    compassParties,
    compassTouched,
    country,
    countryOptions,
    countryPlayerCounts,
    creationInfo,
    dataLoadFailed,
    discordData,
    discordLinked,
    discordPromptDismissed,
    discordRequired,
    dispatchDiscord,
    electorate,
    errorBanner,
    secondProfileCooldownBanner,
    filteredStates,
    formData,
    handleChatProgress,
    handleCountrySelect,
    handleRandomize,
    handleSubmit,
    header,
    isAdmin,
    isLoading,
    isOnePartyState,
    majorParties,
    noPartiesAvailable,
    onDiscordLinked,
    onDiscordAccountChanged,
    discordAccountChanged,
    parties,
    partySelectorVisible,
    partyTouched,
    portrait,
    position,
    regionNoun,
    requirements,
    rulingParty,
    selectedCountry,
    selectedParty,
    selectedPartyPoint,
    selectedState,
    setCompassTouched,
    setFlow,
    setFormData,
    setLoadState,
    setPartyTouched,
    setStats,
    showDiscordPrompt,
    startingCapital,
    statPointsLeft,
    statePlayerCounts,
    states,
    stats,
    userId,
    wealthOptions,
  } = context;

  // ── Shared step bodies ────────────────────────────────────────────────
  // Rendered bare inside the wizard stage card, or wrapped in StepPanel
  // inside the all-steps flow, so neither mode nests duplicate card borders.

  const fullCountries = countryOptions?.filter((o) => o.fullForNow) ?? [];
  const countryContent =
    countryOptions === undefined ? (
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-18 w-full rounded-xl" />
        ))}
      </div>
    ) : countryOptions.length === 0 ? (
      <p className="rounded-xl border border-warning/30 bg-warning/10 px-4 py-3 text-body-sm text-warning">
        No countries are open to new characters right now. Please try again later or contact
        support.
      </p>
    ) : (
      <>
        {fullCountries.length > 0 && (
          <CountryLimitNotice
            fullCountries={fullCountries}
            suggestedCountries={countryOptions.filter(
              (o) => !o.fullForNow && creationInfo?.suggestedCountryIds.includes(o.id)
            )}
            onSelect={handleCountrySelect}
          />
        )}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {countryOptions.map((option) => {
            const selected = country === option.id;
            const full = option.fullForNow === true;
            return (
              <button
                key={option.id}
                type="button"
                disabled={full && !isAdmin}
                onClick={() => handleCountrySelect(option.id)}
                aria-pressed={selected}
                className={`group flex flex-col overflow-hidden rounded-xl border bg-card text-left transition-colors disabled:cursor-not-allowed ${
                  selected
                    ? "border-primary ring-1 ring-primary/30"
                    : full
                      ? "border-card-border"
                      : "border-card-border hover:border-primary/40"
                }`}
              >
                <span className="relative block h-24 w-full overflow-hidden bg-card-muted">
                  <Image
                    src={countryHeroUrl(option.id)}
                    alt=""
                    fill
                    sizes="(max-width: 640px) 100vw, 24rem"
                    unoptimized
                    className={full ? "object-cover grayscale" : "object-cover"}
                  />
                  <span
                    aria-hidden
                    className={`absolute inset-0 ${full ? "bg-black/55" : "bg-black/25"}`}
                  />
                  {full && (
                    <span className="absolute left-3 top-3 rounded-full bg-card px-2.5 py-1 text-body-sm font-semibold text-foreground">
                      Full for now
                    </span>
                  )}
                </span>
                <span
                  className={`flex w-full items-center gap-3 p-3.5 ${
                    selected ? "bg-primary/10" : "bg-card"
                  }`}
                >
                  <span className="relative h-9 w-12 shrink-0 overflow-hidden rounded-md ring-1 ring-card-border">
                    <Image
                      src={option.flagUrl}
                      alt=""
                      fill
                      sizes="48px"
                      className="object-cover"
                      unoptimized={bypassNextImageOptimization(option.flagUrl)}
                    />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      <span className="truncate text-body font-semibold text-foreground">
                        {option.name}
                      </span>
                      {selected && (
                        <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
                          <Check className="h-2.5 w-2.5" aria-hidden />
                        </span>
                      )}
                    </span>
                    <span className="mt-0.5 block truncate text-body-sm text-muted">
                      {option.desc}
                    </span>
                    <span className="mt-1 inline-flex items-center rounded-full border border-card-border bg-card-muted px-2 py-0.5 text-caption tabular-nums text-muted">
                      {formatCount(countryPlayerCounts[option.id.toUpperCase()] ?? 0)}{" "}
                      {(countryPlayerCounts[option.id.toUpperCase()] ?? 0) === 1
                        ? "player"
                        : "players"}
                    </span>
                    {full && (
                      <span className="mt-1 block text-body-sm text-muted">
                        Holds {option.activeSharePercent ?? 0}% of active players
                      </span>
                    )}
                  </span>
                  <span
                    className="inline-flex shrink-0 items-center gap-1 rounded-full border border-card-border bg-card-muted/50 px-2.5 py-0.5 font-mono text-body-sm font-medium text-muted"
                    title={`${option.playerCount} registered players`}
                  >
                    <Users className="h-3 w-3" aria-hidden />
                    {option.playerCount}
                  </span>
                </span>
              </button>
            );
          })}
        </div>

        {isOnePartyState && selectedCountry && (
          <div className="mt-3">
            <OnePartyStateNotice
              countryName={selectedCountry.name}
              rulingPartyName={rulingParty?.name ?? null}
              countryId={selectedCountry.id}
            />
          </div>
        )}
      </>
    );

  const politicianContent = (
    <div className="space-y-4">
      <div className="rounded-xl border border-card-border/70 bg-card-muted/40 p-3.5">
        <FieldCaption required>Name</FieldCaption>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input
            id="characterName"
            type="text"
            value={formData.characterName}
            onChange={(e) => setFormData((prev) => ({ ...prev, characterName: e.target.value }))}
            className="min-w-0 flex-1 bg-card"
            placeholder="e.g. Eleanor Vance"
          />
          <button
            type="button"
            onClick={handleRandomize}
            className="inline-flex min-h-[2.75rem] shrink-0 items-center justify-center gap-1.5 rounded-xl border border-dashed border-card-border bg-card px-4 text-body-sm font-medium text-muted transition-colors hover:border-primary/50 hover:text-foreground"
          >
            <Shuffle className="h-3.5 w-3.5" aria-hidden />
            Randomize all
          </button>
        </div>
      </div>

      <div className="space-y-2">
        <ChipGroup
          label="Wealth"
          required
          hint="Starting capital"
          value={formData.demographics.wealth}
          options={wealthOptions}
          onChange={(wealth) =>
            setFormData((prev) => ({
              ...prev,
              demographics: { ...prev.demographics, wealth },
            }))
          }
        />
        <p className="px-1 text-body-sm text-muted">
          Sets your starting personal cash for founding corporations, investing, and self-funding
          campaigns.
        </p>
      </div>
    </div>
  );

  const regionContent =
    filteredStates.length === 0 ? (
      <p className="rounded-xl border border-dashed border-card-border px-4 py-8 text-center text-body-sm text-muted">
        {!country
          ? "Choose a country first."
          : states.length === 0
            ? `Loading ${regionNoun}s...`
            : `No ${regionNoun}s are available for this country yet.`}
      </p>
    ) : (
      <HomeStatePicker
        states={filteredStates}
        value={formData.homeState}
        onChange={(homeState) => setFormData((prev) => ({ ...prev, homeState }))}
        playerCounts={statePlayerCounts}
        position={position}
        regionNoun={regionNoun}
        parties={parties}
        countryId={country}
      />
    );

  const compassContent = (
    <div className="grid grid-cols-1 gap-5 sm:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
      <CompassPicker
        value={position}
        onChange={(next) => {
          setCompassTouched(true);
          setFormData((prev) => ({ ...prev, policyPositions: { ...next } }));
        }}
        parties={compassParties}
        electorate={null}
        selectedPartyId={formData.party}
        highlightPartyId={closest?.party.id}
        pinColor={selectedParty?.color}
      />

      <div className="space-y-3">
        <AxisStepper
          label="Economic"
          leftLabel="Left"
          rightLabel="Right"
          value={position.economic}
          valueLabel={getEconomicPositionName(position.economic)}
          onChange={(economic) => {
            setCompassTouched(true);
            setFormData((prev) => ({
              ...prev,
              policyPositions: { ...prev.policyPositions, economic },
            }));
          }}
        />
        <AxisStepper
          label="Social"
          leftLabel="Liberal"
          rightLabel="Traditional"
          value={position.social}
          valueLabel={getSocialPositionName(position.social)}
          onChange={(social) => {
            setCompassTouched(true);
            setFormData((prev) => ({
              ...prev,
              policyPositions: { ...prev.policyPositions, social },
            }));
          }}
        />

        <CompassLegend
          position={position}
          parties={compassParties}
          electorate={null}
          regionNoun={regionNoun}
        />
      </div>
    </div>
  );

  const partyContent = !country ? (
    <p className="rounded-xl border border-dashed border-card-border px-4 py-8 text-center text-body-sm text-muted">
      Choose a country first.
    </p>
  ) : (
    <PartyPicker
      countryId={country}
      homeState={formData.homeState}
      value={partyTouched ? formData.party : null}
      onChange={(party) => {
        setPartyTouched(true);
        setFormData((prev) => ({ ...prev, party }));
      }}
      majorParties={majorParties}
      communityParties={communityParties}
      position={position}
      isOnePartyState={isOnePartyState}
    />
  );

  const statsContent = (
    <div className="space-y-3">
      <p className="text-body-sm text-muted">
        Every stat starts at {STAT_MIN}. Spend {STAT_FREE_POINTS} points on top of that. These shift
        as you play.
      </p>
      <StatPointAllocator value={stats} onChange={setStats} />
    </div>
  );

  const countryPanel = (
    <StepPanel
      step={1}
      title="Country"
      subtitle="Sets your offices, parties, currency, and electoral rules."
      complete={Boolean(country)}
    >
      {countryContent}
    </StepPanel>
  );

  const politicianPanel = (
    <StepPanel
      step={2}
      title="The politician"
      subtitle="Voter groups weigh these when they decide whether you are one of them."
      complete={formData.characterName.trim().length >= 2 && backgroundComplete}
      disabled={!country}
    >
      {politicianContent}
    </StepPanel>
  );

  const regionPanel = (
    <StepPanel
      step={4}
      title={`Home ${regionNoun}`}
      subtitle="Your first constituency. Its electorate decides your early races."
      complete={Boolean(formData.homeState)}
      disabled={!country}
    >
      {regionContent}
    </StepPanel>
  );

  const compassPanel = (
    <StepPanel
      step={3}
      title="Where you stand"
      subtitle="Drag your pin. Distance to a platform is what primaries and general elections actually measure."
      complete={compassTouched}
      disabled={!country}
    >
      {compassContent}
    </StepPanel>
  );

  const partyPanel = (
    <StepPanel
      step={5}
      title="Party"
      subtitle="Choose a home region first. Available parties must have a presence there or nearby. Parties requiring approval can be joined by application after starting as Independent."
      complete={partyTouched}
      disabled={!country}
    >
      {partyContent}
    </StepPanel>
  );

  const statsPanel = (
    <StepPanel
      step={6}
      title="Stats"
      subtitle={`Every stat starts at ${STAT_MIN}. Spend ${STAT_FREE_POINTS} points on top of that. These shift as you play.`}
      complete={statPointsLeft === 0}
    >
      <StatPointAllocator value={stats} onChange={setStats} />
    </StepPanel>
  );

  const discordPanel = (
    <DiscordLinkSection
      expectedUserId={userId}
      accountChanged={discordAccountChanged}
      onAccountChanged={onDiscordAccountChanged}
      initialLinked={discordLinked}
      required={discordRequired}
      onLinked={onDiscordLinked}
      onBeforeLink={() => {
        if (userId)
          writeCreateCharacterDraft(userId, {
            country,
            formData,
            stats,
            compassTouched,
            partyTouched,
          });
      }}
      discordId={discordData.discordId}
      discordUsername={discordData.discordUsername}
      discordAvatar={discordData.discordAvatar}
    />
  );

  const discordGateModal = (
    <Modal
      open={
        !discordLinked &&
        (showDiscordPrompt || (authChecked && discordRequired && !discordPromptDismissed))
      }
      onClose={() => {
        dispatchDiscord({ type: "dismiss" });
      }}
      title="Link Discord to create your character"
    >
      <p className="mb-4 text-body-sm text-muted">
        Your account is ready. Link Discord to this account before creating a new character. Your
        character draft is saved, and existing characters remain playable.
      </p>
      {discordPanel}
    </Modal>
  );

  const fileAside = (
    <>
      <CandidateFile
        name={formData.characterName.trim()}
        countryName={selectedCountry?.name ?? null}
        countryFlagUrl={selectedCountry?.flagUrl ?? null}
        regionName={selectedState?.name ?? null}
        electorate={electorate}
        partyName={formData.party === "independent" ? null : (selectedParty?.name ?? null)}
        partyAbbreviation={
          formData.party === "independent" ? null : (selectedParty?.abbreviation ?? null)
        }
        partyColor={formData.party === "independent" ? null : (selectedParty?.color ?? null)}
        partyId={formData.party === "independent" ? null : (selectedParty?.id ?? null)}
        partyCountryId={country ? (country.toUpperCase() as CountryId) : null}
        partyPoint={selectedPartyPoint}
        position={position}
        demographics={formData.demographics}
        startingCapital={startingCapital}
        requirements={requirements}
        isSubmitting={isLoading}
        portrait={portrait}
        header={header}
        defaultBannerUrl={countryHeroUrl(country)}
        parties={parties}
      />

      <p className="mt-3 px-1 text-body-sm text-muted">
        New here?{" "}
        <Link href="/wiki/getting-started" target="_blank" className="text-primary hover:underline">
          Read the new player guide
        </Link>
      </p>
    </>
  );

  // ── Guided wizard assembly ────────────────────────────────────────────
  const politicianSummary = (() => {
    const name = formData.characterName.trim();
    if (name.length < 2) return null;
    const wealthLabel = wealthOptions.find((o) => o.value === formData.demographics.wealth)?.label;
    return wealthLabel ? `${name} · ${wealthLabel}` : name;
  })();

  const backgroundBlocker = !formData.demographics.wealth
    ? "Choose a wealth background."
    : undefined;

  const partyDisplayLabel = !partyTouched
    ? noPartiesAvailable
      ? "Independent"
      : null
    : formData.party === "independent"
      ? "Independent"
      : (selectedParty?.name ?? "Independent");

  const conversationSteps = buildConversationSteps({
    regionNoun,
    partySelectorVisible,
    complete: {
      country: Boolean(country),
      politician: formData.characterName.trim().length >= 2 && backgroundComplete,
      region: Boolean(formData.homeState),
      compass: compassTouched,
      party: noPartiesAvailable || partyTouched,
      stats: statPointsLeft === 0,
      review: requirements.every((r) => r.met),
    },
    blockers: {
      country: "Choose a country.",
      politician:
        formData.characterName.trim().length < 2
          ? "Enter a name with at least two characters."
          : backgroundBlocker,
      region: `Choose a home ${regionNoun}.`,
      compass: "Select a position on the compass.",
      party: "Select a party or select Independent.",
      stats: `Allocate ${statPointsLeft} remaining stat point${statPointsLeft === 1 ? "" : "s"}.`,
    },
    summary: {
      country: selectedCountry?.name ?? null,
      politician: politicianSummary,
      region: selectedState?.name ?? null,
      compass: compassTouched ? ideologyLabel(position) : null,
      party: !partyTouched
        ? null
        : formData.party === "independent"
          ? "Independent"
          : (selectedParty?.name ?? "Independent"),
      stats: statPointsLeft === 0 ? "Allocated" : null,
      review: null,
    },
  });

  const reviewItems: { label: string; value: string }[] = [
    { label: "Country", value: selectedCountry?.name ?? "Not selected" },
    { label: "Politician", value: politicianSummary ?? "Not completed" },
    { label: `Home ${regionNoun}`, value: selectedState?.name ?? "Not selected" },
    {
      label: "Ideology",
      value: `${ideologyLabel(position)} (${getEconomicPositionName(position.economic)}, ${getSocialPositionName(position.social)})`,
    },
    ...(partySelectorVisible
      ? [{ label: "Party", value: partyDisplayLabel ?? "Not selected" }]
      : []),
    {
      label: "Stats",
      value:
        statPointsLeft === 0
          ? "All points allocated"
          : `${statPointsLeft} point${statPointsLeft === 1 ? "" : "s"} remaining`,
    },
  ];

  const renderChatStep = (id: ConversationStepId): ReactNode => {
    switch (id) {
      case "country":
        return countryContent;
      case "politician":
        return politicianContent;
      case "region":
        return regionContent;
      case "compass":
        return compassContent;
      case "party":
        return partyContent;
      case "stats":
        return statsContent;
      case "review":
        return (
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {reviewItems.map((item) => (
                <div
                  key={item.label}
                  className="rounded-xl border border-card-border/70 bg-card-muted/50 p-3"
                >
                  <span className="block font-mono text-body-sm uppercase tracking-[0.12em] text-muted">
                    {item.label}
                  </span>
                  <span className="mt-1 block text-body-sm font-semibold text-foreground">
                    {item.value}
                  </span>
                </div>
              ))}
            </div>

            <p className="rounded-xl border border-primary/25 bg-primary/10 px-4 py-3 text-body-sm text-foreground">
              Review your Candidate Dossier on the right (you can also add an optional portrait and
              header banner there), then click{" "}
              <span className="font-semibold">Enter the arena</span> to launch your career.
            </p>

            {discordPanel}
          </div>
        );
    }
  };

  if (authUnavailable || (authChecked && dataLoadFailed)) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background px-4">
        <div
          role="alert"
          className="w-full max-w-md rounded-2xl border border-card-border bg-card p-6 text-center shadow-panel"
        >
          <h1 className="text-heading font-semibold">We could not load character creation</h1>
          <p className="mt-2 text-body-sm text-muted">
            The game did not answer in time. You are still signed in, and anything you already
            entered is saved on this device.
          </p>
          <button
            type="button"
            onClick={() => {
              setLoadState((prev) => ({
                ...prev,
                authUnavailable: false,
                dataLoadFailed: false,
                attempt: prev.attempt + 1,
              }));
            }}
            className="mt-5 inline-flex min-h-[2.75rem] items-center justify-center rounded-xl bg-primary px-5 text-body-sm font-semibold text-primary-foreground hover:bg-primary-dark"
          >
            Try again
          </button>
        </div>
      </div>
    );
  }

  if (!authChecked) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background">
        <div className="h-10 w-10 animate-spin rounded-full border-2 border-primary border-t-transparent" />
      </div>
    );
  }

  return (
    <div className="flex min-h-screen flex-col bg-background">
      <header className="border-b border-card-border bg-card">
        <div className="mx-auto max-w-7xl px-4 py-4 sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
              <h1 className="text-heading font-bold tracking-tight text-foreground">
                New candidate
              </h1>
              {creationInfo ? (
                <span className="text-body-sm text-muted">{creationInfo.gameDate}</span>
              ) : (
                <Skeleton className="h-4 w-28 rounded" />
              )}
            </div>

            <button
              type="button"
              onClick={() => setFlow(!chatMode)}
              aria-pressed={chatMode}
              className="inline-flex min-h-[2.75rem] shrink-0 items-center gap-2 rounded-lg border border-card-border bg-card-muted/50 px-3.5 py-2 text-body-sm font-medium text-foreground transition-colors hover:border-primary/50 hover:bg-card-elevated"
            >
              {chatMode ? (
                <>
                  <LayoutList className="h-4 w-4 text-muted" aria-hidden />
                  Show all steps
                </>
              ) : (
                <>
                  <Sparkles className="h-4 w-4 text-primary" aria-hidden />
                  Guided wizard
                </>
              )}
            </button>
          </div>

          {creationInfo ? (
            creationInfo.flavorText && (
              <details className="mt-2.5">
                <summary className="cursor-pointer text-body-sm font-medium text-muted hover:text-foreground">
                  How it started ({creationInfo.flavorDate})
                </summary>
                <p className="mt-2 max-w-3xl text-body-sm leading-relaxed text-muted">
                  {creationInfo.flavorText}
                </p>
              </details>
            )
          ) : (
            <Skeleton className="mt-2.5 h-5 w-48 rounded" />
          )}
        </div>
      </header>

      {discordGateModal}
      <form onSubmit={handleSubmit} className="flex-1">
        <div className="mx-auto grid max-w-7xl grid-cols-1 gap-6 px-4 py-6 sm:px-6 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start">
          {/* ── Working column ──────────────────────────────────────────── */}
          <div className="min-w-0">
            {secondProfileCooldownBanner && (
              <div className="mb-4">{secondProfileCooldownBanner}</div>
            )}
            {chatMode ? (
              <ConversationShell
                steps={conversationSteps}
                renderStep={renderChatStep}
                alert={errorBanner}
                initialActiveId={chatProgress.activeId ?? undefined}
                initialReached={chatProgress.reached.length > 0 ? chatProgress.reached : undefined}
                onProgressChange={handleChatProgress}
              />
            ) : (
              <div className="space-y-4">
                {errorBanner}
                {countryPanel}
                {politicianPanel}
                {compassPanel}
                {regionPanel}
                {partySelectorVisible && partyPanel}
                {statsPanel}
                {discordPanel}
              </div>
            )}
          </div>

          {/* ── Persistent live dossier ─────────────────────────────────── */}
          <aside className="min-w-0 lg:sticky lg:top-[4.5rem]">{fileAside}</aside>
        </div>
      </form>

      <footer className="mt-auto border-t border-card-border/60 bg-background">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-4 py-3 sm:px-6">
          <p className="text-body-sm text-muted">A House Divided · political simulation</p>
          <Link href="/dashboard" className="text-body-sm text-muted hover:text-foreground">
            Back to dashboard
          </Link>
        </div>
      </footer>
    </div>
  );
}
