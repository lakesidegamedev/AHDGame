import { Suspense, type ReactNode } from "react";
import { CountryCrisisNotice } from "@/components/crises/CountryCrisisNotice";
import { CorporationsIntlBoundary } from "@/i18n/CorporationsIntlBoundary";
import { canonicalRegionId } from "@/lib/constants/countries";

export default async function RegionLayout({
  params,
  children,
}: {
  params: Promise<{ code: string; id: string }>;
  children: ReactNode;
}) {
  const { code, id } = await params;
  const countryId = code.toUpperCase();
  return (
    <>
      <Suspense fallback={null}>
        <CountryCrisisNotice
          countryId={countryId}
          regionId={canonicalRegionId(countryId, id)}
          className="mx-4 mt-3 xl:mx-auto xl:max-w-7xl"
        />
      </Suspense>
      <CorporationsIntlBoundary>{children}</CorporationsIntlBoundary>
    </>
  );
}
