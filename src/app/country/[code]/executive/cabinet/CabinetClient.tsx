"use client";

import { type CountryId } from "@/lib/constants/countriesCore";
import type { GovernmentType } from "@/lib/constants/countriesCoreTables";
import { COUNTRY_CLIENT_CONFIGS } from "@/lib/constants/countryClientConfig";
import PresidentialCabinetClient from "./PresidentialCabinetClient";
import ParliamentaryCabinetClient from "./ParliamentaryCabinetClient";
import CabinetPlaceholder from "./CabinetPlaceholder";
import {
  PARLIAMENTARY_CABINET_CONFIGS,
  isParliamentaryCabinetCountry,
} from "./parliamentaryCabinetConfig";

interface Props {
  countryId: CountryId;
  /**
   * The LIVE system, resolved server-side. Absent, the compiled config
   * answers, which is right for every country no runtime event has changed.
   */
  governmentType?: GovernmentType;
}

/**
 * Dispatch keyed on the RUNTIME government type, not the country id: a
 * constitutional reform that installs a presidency flips this page to the
 * presidential cabinet room (President nominates, Senate confirms) on the next
 * load, instead of the parliamentary roster of a system the country no longer
 * has. Seed-presidential countries reach the same room through their compiled
 * type. Other countries either share the parliamentary client or fall through
 * to the placeholder.
 */
export default function CabinetClient({ countryId, governmentType }: Props) {
  const config = COUNTRY_CLIENT_CONFIGS[countryId];
  const effectiveGovernmentType = governmentType ?? config.governmentType;

  if (effectiveGovernmentType === "presidential") {
    return <PresidentialCabinetClient countryId={countryId} />;
  }

  if (isParliamentaryCabinetCountry(countryId)) {
    return <ParliamentaryCabinetClient config={PARLIAMENTARY_CABINET_CONFIGS[countryId]} />;
  }

  return <CabinetPlaceholder countryId={countryId} countryName={config.name} />;
}
