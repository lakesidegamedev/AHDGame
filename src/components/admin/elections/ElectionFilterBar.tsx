"use client";

import { US_STATES } from "@/lib/countries/us/usStateCodes";
import { UK_REGIONS } from "@/lib/countries/uk/data/ukRegionDirectory";
import { JP_REGIONS } from "@/lib/countries/jp/data/jpRegionDirectory";
import { ieRegions } from "@/lib/countries/ie/data/ieRegions";
import { COUNTRY_CLIENT_CONFIGS } from "@/lib/constants/countryClientConfig";
import { useRegisteredCountries } from "@/contexts/RegisteredCountriesContext";
import type {
  ElectionsManageAction,
  ElectionTypeFilter,
  CountryFilter,
} from "./electionsAdminTypes";
import { sortByRegionLabel } from "@/lib/regionOptions";

const UK_REGION_IDS = UK_REGIONS.map((r) => r.id);
const JP_REGION_IDS = JP_REGIONS.map((r) => r.id);
const IE_REGION_IDS = ieRegions.map((r) => r._id);

interface ElectionFilterBarProps {
  filterCountry: CountryFilter;
  filterType: ElectionTypeFilter;
  filterState: string;
  loading: boolean;
  dispatch: React.Dispatch<ElectionsManageAction>;
  onRefresh: () => void;
}

export function ElectionFilterBar({
  filterCountry,
  filterType,
  filterState,
  loading,
  dispatch,
  onRefresh,
}: ElectionFilterBarProps) {
  const registered = useRegisteredCountries();
  return (
    <div className="mb-4 flex items-center gap-3 flex-wrap">
      <span className="text-body text-muted">Filter:</span>
      <select
        value={filterCountry}
        onChange={(e) =>
          dispatch({ type: "SET_FILTER_COUNTRY", value: e.target.value as CountryFilter })
        }
        className="rounded-lg border border-card-border bg-background px-3 py-2 text-body"
      >
        <option value="">All countries</option>
        {registered.map((id) => (
          <option key={id} value={id}>
            {COUNTRY_CLIENT_CONFIGS[id].name} Only
          </option>
        ))}
      </select>
      <select
        value={filterType}
        onChange={(e) =>
          dispatch({ type: "SET_FILTER_TYPE", value: e.target.value as ElectionTypeFilter })
        }
        className="rounded-lg border border-card-border bg-background px-3 py-2 text-body"
      >
        <option value="">All types</option>
        <option value="senate">Senate only</option>
        <option value="house">House only</option>
        <option value="commons">Commons only</option>
        <option value="governor">Governor only</option>
        <option value="stateSenate">State Senate only</option>
        <option value="president">President only</option>
        <option value="shugiin">Shūgiin only</option>
        <option value="sangiin">Sangiin only</option>
        <option value="bundestag">Bundestag only</option>
        <option value="landtag">Landtag only</option>
        <option value="ministerPresident">Minister-president only</option>
        <option value="regionalCouncil">Regional council only</option>
        <option value="npcDelegate">NPC delegate only</option>
        <option value="peoplesCongress">People&apos;s Congress only</option>
        <option value="dail">Dáil Éireann Only</option>
        <option value="seanad">Seanad Éireann Only</option>
        <option value="uachtaran">Uachtarán na hÉireann Only</option>
        <option value="localCouncil">IE local council only</option>
      </select>
      <select
        value={filterState}
        onChange={(e) => dispatch({ type: "SET_FILTER_STATE", value: e.target.value })}
        className="rounded-lg border border-card-border bg-background px-3 py-2 text-body"
      >
        <option value="">All states/Regions</option>
        <optgroup label="US">
          {sortByRegionLabel(US_STATES, (s) => s).map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </optgroup>
        <optgroup label="UK">
          {sortByRegionLabel(UK_REGION_IDS, (id) => id).map((id) => (
            <option key={id} value={id}>
              {id}
            </option>
          ))}
        </optgroup>
        <optgroup label="JP">
          {sortByRegionLabel(JP_REGION_IDS, (id) => id).map((id) => (
            <option key={id} value={id}>
              {id}
            </option>
          ))}
        </optgroup>
        <optgroup label="IE">
          {sortByRegionLabel(IE_REGION_IDS, (id) => id).map((id) => (
            <option key={id} value={id}>
              {id}
            </option>
          ))}
        </optgroup>
      </select>
      <button
        onClick={onRefresh}
        disabled={loading}
        className="rounded-lg border border-card-border px-3 py-2 text-body hover:bg-background"
      >
        Refresh
      </button>
    </div>
  );
}
