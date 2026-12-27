"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import Image from "next/image";
import { ProfilePictureLightbox } from "@/app/profile/components/ProfilePictureLightbox";
import { CampaignSongPlayer } from "@/components/CampaignSongPlayer";
import { CountryFlag } from "@/components/CountryFlag";
import { Skeleton } from "@/components/ui/Skeleton";
import type { CountryId } from "@/lib/constants/countriesCore";
import { PROFILE_HERO_OVERLAP_CLASSES } from "@/lib/constants/profileHeroLayout";
import type { ProfileBorderKey } from "@/lib/db/types/patreon";
import { bypassNextImageOptimization } from "@/lib/images/bypassImageOptimization";
import { countryUrl } from "@/lib/urls";

interface ImperialCorporation {
  id: string;
  name: string;
  type: string;
  sequentialId: number;
  sharePrice: number;
}

interface ImperialData {
  id: string;
  name: string;
  title: string;
  fullName: string;
  gender: string;
  countryId: string;
  homeState: string;
  sequentialId: number;
  royalHouse: string;
  coatOfArmsUrl?: string;
  avatarUrl?: string;
  profileHeaderImageUrl?: string;
  borderKey?: string;
  tintColor?: string;
  bio?: string;
  campaignSongUrl?: string;
  corporations: ImperialCorporation[];
  createdAt: string;
}

export default function ImperialProfileClient({ id }: { id: string }) {
  const [data, setData] = useState<ImperialData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch(`/api/imperial-characters/${id}`)
      .then((r) => {
        if (!r.ok) throw new Error("Not found");
        return r.json();
      })
      .then((json) => {
        setData(json.imperial);
        setLoading(false);
      })
      .catch((err) => {
        setError(err.message);
        setLoading(false);
      });
  }, [id]);

  if (loading) {
    return (
      <div className="mx-auto max-w-4xl space-y-6 px-4 pb-16 sm:px-6 lg:px-8">
        <Skeleton className="h-40 w-full rounded-t-2xl sm:h-56" />
        <div className="flex items-end gap-4">
          <Skeleton className="h-24 w-24 rounded-2xl" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-7 w-64" />
            <Skeleton className="h-4 w-40" />
          </div>
        </div>
        <Skeleton className="h-40 w-full rounded-xl" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <p className="text-muted">Imperial character not found.</p>
      </div>
    );
  }

  const countryId = data.countryId.toUpperCase() as CountryId;

  return (
    <div className="mx-auto max-w-4xl pb-16">
      {/* Hero / Header Image */}
      <div className="relative h-40 overflow-hidden rounded-t-2xl bg-gradient-to-br from-primary/20 to-primary/5 sm:h-56">
        {data.profileHeaderImageUrl ? (
          <Image
            src={data.profileHeaderImageUrl}
            alt=""
            fill
            sizes="(max-width: 1024px) 100vw, 1024px"
            className="object-cover"
            priority
            unoptimized={bypassNextImageOptimization(data.profileHeaderImageUrl)}
          />
        ) : (
          <div className="absolute inset-0 bg-gradient-to-br from-gold/25 via-primary/10 to-gold/15" />
        )}
      </div>

      {/* Overlap row */}
      <div
        className={`relative z-10 px-4 pb-5 pt-0 sm:px-6 lg:px-8 ${PROFILE_HERO_OVERLAP_CLASSES}`}
      >
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between sm:gap-6">
          <div className="flex min-w-0 flex-row items-end gap-3 sm:gap-6">
            {/* Avatar */}
            <div className="shrink-0">
              <div
                className={
                  data.borderKey
                    ? "rounded-2xl bg-transparent p-0 shadow-xl ring-0 sm:p-0"
                    : "rounded-2xl bg-card p-0.5 shadow-xl ring-1 ring-card-border sm:p-1"
                }
              >
                <ProfilePictureLightbox
                  avatarUrl={data.avatarUrl}
                  characterName={data.fullName}
                  borderKey={(data.borderKey as ProfileBorderKey) ?? null}
                  tintColor={data.tintColor}
                />
              </div>
            </div>

            {/* Name + badges */}
            <div className="min-w-0 flex-1 space-y-0.5 sm:space-y-1">
              <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                <h1 className="text-heading font-bold tracking-tight text-foreground sm:text-display md:text-display">
                  {data.fullName}
                </h1>
                {/* Admin chip */}
                <span className="rounded-full border border-warning/30 bg-warning/10 px-1.5 py-0.5 text-body-sm font-bold uppercase tracking-wider text-warning sm:px-2 sm:text-body-sm">
                  Admin
                </span>
                {/* Imperial chip */}
                <span className="rounded-full border border-gold/30 bg-gold/10 px-1.5 py-0.5 text-body-sm font-bold uppercase tracking-wider text-gold sm:px-2 sm:text-body-sm">
                  {data.title}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2 text-body-sm text-muted sm:text-body">
                <Link
                  href={countryUrl(countryId)}
                  className="inline-flex items-center gap-1.5 transition-colors hover:text-foreground hover:underline"
                >
                  <CountryFlag country={countryId} size="sm" />
                  <span>{data.royalHouse}</span>
                </Link>
              </div>
            </div>
          </div>

          {/* Coat of Arms (desktop) */}
          {data.coatOfArmsUrl && (
            <div className="hidden sm:block shrink-0">
              <Image
                src={data.coatOfArmsUrl}
                alt="Coat of Arms"
                width={80}
                height={80}
                className="rounded-lg border border-card-border shadow-md"
                unoptimized={bypassNextImageOptimization(data.coatOfArmsUrl)}
              />
            </div>
          )}
        </div>
      </div>

      {/* Content */}
      <div className="space-y-6 px-4 sm:px-6 lg:px-8">
        {/* Coat of Arms (mobile) */}
        {data.coatOfArmsUrl && (
          <div className="flex justify-center sm:hidden">
            <Image
              src={data.coatOfArmsUrl}
              alt="Coat of Arms"
              width={80}
              height={80}
              className="rounded-lg border border-card-border shadow-md"
              unoptimized={bypassNextImageOptimization(data.coatOfArmsUrl)}
            />
          </div>
        )}

        {/* Bio */}
        {data.bio && (
          <div className="rounded-2xl border border-card-border bg-card p-4 sm:p-6">
            <h2 className="mb-2 text-body font-semibold text-muted">Biography</h2>
            <p className="text-body leading-relaxed text-foreground/80">{data.bio}</p>
          </div>
        )}

        {/* Corporation Holdings */}
        {data.corporations.length > 0 && (
          <div className="rounded-2xl border border-card-border bg-card p-4 sm:p-6">
            <h2 className="mb-3 text-body font-semibold text-muted">Royal holdings</h2>
            <div className="space-y-2">
              {data.corporations.map((corp) => (
                <Link
                  key={corp.id}
                  href={`/corporation/${corp.sequentialId}`}
                  className="flex items-center justify-between rounded-xl border border-card-border bg-background/50 px-4 py-3 transition-colors hover:bg-card-hover"
                >
                  <div>
                    <p className="text-body font-semibold text-foreground">{corp.name}</p>
                    <p className="text-body-sm text-muted capitalize">
                      {corp.type.replace(/_/g, " ")}
                    </p>
                  </div>
                  <p className="text-body font-medium tabular-nums text-foreground">
                    ${corp.sharePrice.toFixed(2)}
                  </p>
                </Link>
              ))}
            </div>
          </div>
        )}

        {/* Campaign Song */}
        {data.campaignSongUrl && (
          <div className="store-app-hidden rounded-2xl border border-card-border bg-card p-4 sm:p-6">
            <CampaignSongPlayer
              videoId={data.campaignSongUrl}
              characterName={data.fullName}
              label="Royal anthem"
            />
          </div>
        )}
      </div>
    </div>
  );
}
