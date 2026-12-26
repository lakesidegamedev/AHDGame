"use client";

import Image from "next/image";
import { CheckCircle2, Camera, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { bypassNextImageOptimization } from "@/lib/images/bypassImageOptimization";
import { getEconomicPositionName, getSocialPositionName } from "@/lib/utils/politics";
import { medianVoterLeanLabel } from "@/lib/regionLean/medianVoterLean";
import type { PartyLabelSource } from "@/lib/regionLean/partyLabel";
import {
  ALIGNMENT_META,
  alignmentBand,
  compassDistance,
  ideologyLabel,
  type CompassPoint,
} from "@/lib/registration/alignment";
import { PartyLogo } from "@/components/PartyLogo";
import type { CountryId } from "@/lib/constants/countriesCore";
import { ALLOWED_IMAGE_TYPES, type PickedImage } from "./useImagePick";

export interface CandidateFileRequirement {
  /** Stable key so React can list these without index churn. */
  key: string;
  label: string;
  met: boolean;
}

interface CandidateFileProps {
  name: string;
  countryName: string | null;
  countryFlagUrl: string | null;
  regionName: string | null;
  electorate: CompassPoint | null;
  partyName: string | null;
  /** Short form used in the tight distance rows. */
  partyAbbreviation: string | null;
  partyColor: string | null;
  /** Party sequentialId, for the logo. Null while unaffiliated. */
  partyId: string | null;
  /** Country of the chosen party, for logo resolution. */
  partyCountryId: CountryId | null;
  partyPoint: CompassPoint | null;
  position: CompassPoint;
  demographics?: { race: string; gender: string; education: string; wealth: string };
  startingCapital: string | null;
  requirements: CandidateFileRequirement[];
  isSubmitting: boolean;
  /** Optional portrait and header the player chose; uploaded after creation. */
  portrait: PickedImage;
  header: PickedImage;
  /** Fallback hero banner when no custom header image has been chosen. */
  defaultBannerUrl?: string | null;
  /** The country's parties; retained on props for caller compatibility. */
  parties?: readonly PartyLabelSource[];
}

/**
 * The live candidate dossier. Every choice on the left writes into this panel
 * immediately, so the player sees the politician they are assembling, and the
 * policy distances that will decide their first election, before submitting.
 */
export function CandidateFile({
  name,
  countryName,
  countryFlagUrl,
  regionName,
  electorate,
  partyName,
  partyAbbreviation,
  partyColor,
  partyId,
  partyCountryId,
  partyPoint,
  position,
  startingCapital,
  requirements,
  isSubmitting,
  portrait,
  header,
  defaultBannerUrl,
}: CandidateFileProps) {
  const accent = partyColor ?? "var(--color-primary)";
  const hasPartyColor = Boolean(partyColor);
  const outstanding = requirements.filter((r) => !r.met);
  const metCount = requirements.length - outstanding.length;

  const partyDistance = partyPoint ? compassDistance(position, partyPoint) : null;

  return (
    <div className="overflow-hidden rounded-xl border border-card-border bg-card">
      {/* Top dossier header */}
      <div className="flex items-center justify-between gap-2 border-b border-card-border/80 bg-card-muted/50 px-4 py-2.5">
        <span className="text-body-sm font-semibold text-muted">Candidate dossier</span>
        <div className="flex items-center gap-2">
          {requirements.length > 0 && (
            <span
              className={`rounded-full border px-2 py-0.5 font-mono text-body-xs font-semibold ${
                outstanding.length === 0
                  ? "border-success/40 bg-success/10 text-success"
                  : "border-card-border bg-card text-muted"
              }`}
            >
              {metCount}/{requirements.length}
            </span>
          )}
          {countryFlagUrl && countryName && (
            <span className="relative h-4 w-6 overflow-hidden rounded-sm ring-1 ring-card-border">
              <Image
                src={countryFlagUrl}
                alt={countryName}
                fill
                sizes="24px"
                className="object-cover"
                unoptimized={bypassNextImageOptimization(countryFlagUrl)}
              />
            </span>
          )}
        </div>
      </div>

      {/* Banner band using the player's header upload or the country hero fallback. */}
      <div className="relative h-24 w-full overflow-hidden bg-card-muted">
        {header.previewUrl ? (
          <Image
            src={header.previewUrl}
            alt=""
            aria-hidden
            fill
            sizes="22rem"
            unoptimized
            className="object-cover"
          />
        ) : (
          <>
            <Image
              src={defaultBannerUrl ?? "/static/actions/2027/hero.webp"}
              alt=""
              aria-hidden
              fill
              sizes="22rem"
              unoptimized
              className="object-cover"
            />
            <div aria-hidden className="absolute inset-0 bg-black/30" />
          </>
        )}
        <ImagePickButton
          image={header}
          label="header image"
          className="absolute right-2.5 top-2.5"
        />
      </div>

      {/* Portrait & identity */}
      <div className="px-4 pb-4">
        <div className="-mt-10 mb-2.5 flex items-end gap-2.5">
          <div
            className="relative z-10 h-20 w-20 shrink-0 overflow-hidden rounded-xl border-2 bg-card-muted"
            style={{ borderColor: hasPartyColor ? accent : "var(--color-card-border)" }}
          >
            {portrait.previewUrl ? (
              <Image
                src={portrait.previewUrl}
                alt=""
                fill
                sizes="80px"
                unoptimized
                className="object-cover"
              />
            ) : (
              <span className="flex h-full w-full items-center justify-center text-heading-lg font-bold text-muted/70">
                {name.trim().charAt(0).toUpperCase() || "?"}
              </span>
            )}
          </div>
          <ImagePickButton image={portrait} label="portrait" className="relative z-10 mb-1" />
        </div>

        {(portrait.error || header.error) && (
          <p role="alert" className="mb-2 text-body-sm text-error">
            {portrait.error ?? header.error}
          </p>
        )}

        <p
          className={`text-heading font-bold leading-tight tracking-tight ${
            name ? "text-foreground" : "italic text-muted/65"
          }`}
        >
          {name || "Unnamed candidate"}
        </p>

        {/* Div rather than p so PartyLogo's div never triggers a hydration mismatch. */}
        <div className="mt-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-body-sm text-muted">
          {partyName ? (
            <span className="inline-flex min-w-0 items-center gap-1.5">
              {partyId && partyCountryId && (
                <PartyLogo
                  partyId={partyId}
                  partyColor={accent}
                  countryId={partyCountryId}
                  size="h-4 w-4"
                  className="shrink-0"
                />
              )}
              <span className="font-semibold" style={{ color: hasPartyColor ? accent : undefined }}>
                {partyName}
              </span>
            </span>
          ) : (
            <span className="italic">No affiliation</span>
          )}
          {regionName && (
            <>
              <span aria-hidden>·</span>
              <span>{regionName}</span>
            </>
          )}
        </div>
      </div>

      {/* Snapshot stat tiles */}
      <div className="space-y-3 border-t border-card-border/70 px-4 py-3.5">
        <div className="grid grid-cols-2 gap-2">
          <div className="rounded-xl border border-card-border/70 bg-card-muted/50 p-2.5">
            <span className="block text-body-xs font-medium text-muted">Ideology</span>
            <span className="mt-1 block text-body-sm font-semibold text-foreground">
              {ideologyLabel(position)}
            </span>
          </div>
          <div className="rounded-xl border border-card-border/70 bg-card-muted/50 p-2.5">
            <span className="block text-body-xs font-medium text-muted">Starting capital</span>
            <span className="mt-1 block font-mono text-body-sm font-semibold text-foreground">
              {startingCapital ?? "Not set"}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <span className="rounded-md border border-card-border/70 bg-card-muted/40 px-2 py-0.5 text-body-xs text-muted">
            Econ:{" "}
            <span className="font-medium text-foreground">
              {getEconomicPositionName(position.economic)} ({signed(position.economic)})
            </span>
          </span>
          <span className="rounded-md border border-card-border/70 bg-card-muted/40 px-2 py-0.5 text-body-xs text-muted">
            Social:{" "}
            <span className="font-medium text-foreground">
              {getSocialPositionName(position.social)} ({signed(position.social)})
            </span>
          </span>
        </div>
      </div>

      {/* Electoral fit */}
      {(partyDistance != null || (electorate != null && regionName != null)) && (
        <div className="space-y-2 border-t border-card-border/70 px-4 py-3.5">
          <span className="block text-body-xs font-medium text-muted">Electoral fit</span>
          {partyDistance != null && partyName && (
            <VerdictLine
              label={`Distance to ${partyAbbreviation ?? partyName}`}
              distance={partyDistance}
              detail="Primaries punish candidates who run against their own platform."
            />
          )}
          {electorate != null && regionName && (
            <div className="rounded-xl border border-card-border/60 bg-card-muted/40 p-2.5">
              <span className="block text-body-sm font-medium text-foreground/90">
                {regionName} voters
              </span>
              <p className="mt-1 text-body-sm leading-snug text-muted">
                Median Voter Lean: {medianVoterLeanLabel(electorate.economic, electorate.social)}
              </p>
            </div>
          )}
        </div>
      )}

      {/* Checklist & Submit */}
      <div className="border-t border-card-border/70 bg-card-muted/30 px-4 py-3.5">
        {outstanding.length > 0 ? (
          <ul className="mb-3 space-y-1.5">
            {outstanding.map((r) => (
              <li key={r.key} className="flex items-center gap-2 text-body-sm text-muted">
                <span
                  aria-hidden
                  className="h-1.5 w-1.5 shrink-0 rounded-full border border-muted"
                />
                {r.label}
              </li>
            ))}
          </ul>
        ) : (
          <p className="mb-3 flex items-center gap-1.5 text-body-sm font-medium text-success">
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden />
            File complete.
          </p>
        )}

        <Button
          type="submit"
          variant="primary"
          size="lg"
          isLoading={isSubmitting}
          disabled={outstanding.length > 0}
          className="w-full"
        >
          {isSubmitting ? "Filing..." : "Enter the arena"}
        </Button>
      </div>
    </div>
  );
}

function signed(n: number): string {
  return n > 0 ? `+${n}` : String(n);
}

/**
 * Small camera affordance over the header / portrait. Both images are optional;
 * they upload after the character exists and can also be set later from the
 * profile page.
 */
function ImagePickButton({
  image,
  label,
  className = "",
}: {
  image: PickedImage;
  label: string;
  className?: string;
}) {
  return (
    <span className={`flex items-center gap-1 ${className}`}>
      <label
        className="flex h-7 cursor-pointer items-center gap-1 rounded-lg border border-card-border bg-background/90 px-2 text-body-xs font-medium text-muted backdrop-blur-sm transition-colors hover:border-primary/50 hover:text-foreground"
        title={`Add a ${label} (optional)`}
      >
        <Camera className="h-3.5 w-3.5" aria-hidden />
        <span className="sr-only">{`Add a ${label}`}</span>
        <input
          type="file"
          accept={ALLOWED_IMAGE_TYPES.join(",")}
          className="sr-only"
          onChange={(e) => image.pick(e.target.files?.[0] ?? null)}
        />
      </label>
      {image.previewUrl && (
        <button
          type="button"
          onClick={image.clear}
          title={`Remove ${label}`}
          className="flex h-7 w-7 items-center justify-center rounded-lg border border-card-border bg-background/90 text-muted backdrop-blur-sm transition-colors hover:border-error/50 hover:text-error"
        >
          <X className="h-3.5 w-3.5" aria-hidden />
          <span className="sr-only">{`Remove ${label}`}</span>
        </button>
      )}
    </span>
  );
}

function VerdictLine({
  label,
  distance,
  detail,
}: {
  label: string;
  distance: number;
  detail?: string;
}) {
  const meta = ALIGNMENT_META[alignmentBand(distance)];
  return (
    <div className="rounded-xl border border-card-border/60 bg-card-muted/40 p-2.5">
      <div className="flex items-start justify-between gap-2">
        <span className="min-w-0 text-body-sm font-medium text-foreground/90">{label}</span>
        <span
          className={`shrink-0 rounded-full border px-2 py-0.5 font-mono text-body-xs font-semibold ${meta.toneClass}`}
        >
          {meta.label} {distance.toFixed(1)}
        </span>
      </div>
      {detail && <p className="mt-1 text-body-sm leading-snug text-muted">{detail}</p>}
    </div>
  );
}
