import type { CreateIndexesOptions, IndexSpecification } from "mongodb";

// Portfolio lists and foreign-installation duplicate checks share the country prefix.
export const CABINET_ESTATES_INDEX_SPECS: readonly {
  collection: string;
  key: IndexSpecification;
  options: CreateIndexesOptions & { name: string };
}[] = [
  {
    collection: "cabinetEstates",
    key: { countryId: 1, positionId: 1, archetypeId: 1, siteScope: 1, siteId: 1 },
    options: { name: "cabinetEstates_countryId_positionId_archetypeId_siteScope_siteId" },
  },
];
