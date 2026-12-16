/** Strategic directions and the two supply systems have independent activation rules. */
export function groupCapabilities(input: {
  marketSystemMode?: string;
  groupSupplyCoordinationEnabled?: boolean;
  fundedMarketActive?: boolean;
}) {
  const fundedGroupSupplyEnabled = input.fundedMarketActive === true;
  const legacyGroupSupplyEnabled =
    input.marketSystemMode === "plants" && input.groupSupplyCoordinationEnabled === true;
  const supplyEngineEnabled = fundedGroupSupplyEnabled || legacyGroupSupplyEnabled;
  return {
    directionsEnabled: true,
    supplyEngineEnabled,
    fundedGroupSupplyEnabled,
    internalSupplyEnabled: input.marketSystemMode === "plants" && !supplyEngineEnabled,
  };
}
