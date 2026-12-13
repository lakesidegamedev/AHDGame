import type { OperatingSectorType } from "@/lib/constants/corporationsTables";

export type CarbonIntensityTier = "zero_emission" | "low_carbon" | "moderate" | "high_carbon";

export interface CarbonIntensityAssessment {
  /** Multiplier applied to the sector's carbon-exposed output slice (0 = completely exempt). */
  factor: number;
  /** Baseline emitting factor for this sector type under conventional methods (used for GDP-proxy netting). */
  baselineFactor: number;
  tier: CarbonIntensityTier;
  label: string;
  reason: string;
}

/**
 * Fraction of a sector's gross revenue treated as its carbon-exposed output slice.
 * At 0.25, a 10% Carbon Tax equals 2.50% of revenue on a conventional fossil plant (factor 1.0),
 * 1.125% on a gas-fired plant (factor 0.45), and 0.00% on solar/wind/hydro/nuclear (factor 0.0).
 */
export const CARBON_REVENUE_ASSESSMENT_SHARE = 0.25;

interface MethodCarbonRule {
  factor: number;
  reason: string;
}

const SECTOR_DEFAULT_CARBON: Record<OperatingSectorType, MethodCarbonRule> = {
  energy: {
    factor: 1.0,
    reason: "Conventional fossil-fuel power generation carries full carbon exposure.",
  },
  extraction: {
    factor: 0.8,
    reason: "Diversified resource extraction carries heavy industrial fuel and process emissions.",
  },
  chemical_industries: {
    factor: 0.85,
    reason: "Industrial chemical feedstocks carry high process and heat emissions.",
  },
  manufacturing: {
    factor: 0.65,
    reason: "Standard industrial manufacturing uses fossil heat and material inputs.",
  },
  logistics: {
    factor: 0.8,
    reason: "Conventional freight and fleet operations burn diesel and marine fuels.",
  },
  agriculture: {
    factor: 0.55,
    reason: "Traditional farming generates fuel, fertilizer, and livestock emissions.",
  },
  construction: {
    factor: 0.6,
    reason: "General contracting relies on cement, steel, and heavy site machinery.",
  },
  defense: {
    factor: 0.45,
    reason: "Standard defense manufacturing uses heavy metals and propulsion systems.",
  },
  real_estate: {
    factor: 0.2,
    reason: "Conventional property portfolios carry modest operational building emissions.",
  },
  telecommunications: {
    factor: 0.05,
    reason: "Telecom networks have minimal direct emissions outside data centers.",
  },
  technology: {
    factor: 0.0,
    reason: "Software and digital technology services are exempt from direct carbon levies.",
  },
  financial: {
    factor: 0.0,
    reason: "Financial services produce negligible direct emissions and are exempt.",
  },
  healthcare: {
    factor: 0.0,
    reason: "Healthcare services are exempt from direct carbon taxation.",
  },
  media: {
    factor: 0.0,
    reason: "Media and publishing operations are exempt from direct carbon taxation.",
  },
  retail: {
    factor: 0.0,
    reason: "Retail distribution is exempt from direct carbon taxation (fuel is taxed upstream).",
  },
};

const METHOD_CARBON_OVERRIDES: Partial<
  Record<OperatingSectorType, Record<string, MethodCarbonRule>>
> = {
  energy: {
    solar: {
      factor: 0.0,
      reason: "Solar power generation is zero-emission and pays no carbon tax.",
    },
    wind: {
      factor: 0.0,
      reason: "Wind power generation is zero-emission and pays no carbon tax.",
    },
    hydroelectric: {
      factor: 0.0,
      reason: "Hydroelectric generation is zero-emission and pays no carbon tax.",
    },
    nuclear: {
      factor: 0.0,
      reason: "Nuclear generation produces zero carbon emissions and is exempt.",
    },
    advanced_fission: {
      factor: 0.0,
      reason: "Advanced nuclear fission produces zero carbon emissions and is exempt.",
    },
    fusion: {
      factor: 0.0,
      reason: "Fusion generation produces zero carbon emissions and is exempt.",
    },
    fusion_commercial: {
      factor: 0.0,
      reason: "Commercial fusion produces zero carbon emissions and is exempt.",
    },
    grid_storage_utility: {
      factor: 0.05,
      reason: "Grid-scale storage balances clean power with near-zero direct emissions.",
    },
    smart_grid: {
      factor: 0.1,
      reason: "Smart grid management minimizes peak fossil dispatch emissions.",
    },
    gas_fired: {
      factor: 0.45,
      reason: "Natural gas generation emits less than half the carbon of coal.",
    },
    standard: {
      factor: 1.0,
      reason: "Conventional fossil-fuel generation pays the full carbon tax rate.",
    },
  },
  extraction: {
    coal_mining: {
      factor: 1.2,
      reason: "Thermal and metallurgical coal mining carries the highest carbon intensity.",
    },
    oil_gas: {
      factor: 1.0,
      reason: "Crude oil and gas extraction carries full carbon tax exposure.",
    },
    hydraulic_fracturing: {
      factor: 0.95,
      reason: "Hydraulic fracturing carries high methane and extraction emissions.",
    },
    natural_gas_drilling: {
      factor: 0.75,
      reason: "Gas-focused drilling carries lower carbon intensity than coal or heavy oil.",
    },
    iron_mining: {
      factor: 0.6,
      reason: "Metals mining carries moderate diesel and ore-processing emissions.",
    },
    rare_earth_mining: {
      factor: 0.55,
      reason: "Rare earth extraction carries moderate refining and energy emissions.",
    },
    autonomous_deep_mining: {
      factor: 0.4,
      reason: "Electrified autonomous deep mining cuts diesel fleet emissions substantially.",
    },
    timber_logging: {
      factor: 0.25,
      reason: "Managed timber operations carry a low direct carbon footprint.",
    },
    space_resources: {
      factor: 0.15,
      reason: "Off-world resource operations carry minimal terrestrial emissions.",
    },
  },
  chemical_industries: {
    direct_air_capture: {
      factor: 0.0,
      reason: "Direct air capture removes carbon and is fully exempt from carbon tax.",
    },
    pharmaceuticals: {
      factor: 0.25,
      reason: "Pharmaceutical synthesis carries a low carbon footprint per unit of revenue.",
    },
    specialty_chemicals: {
      factor: 0.5,
      reason: "Specialty chemicals carry moderate process emissions.",
    },
    fertilizers: {
      factor: 0.95,
      reason: "Nitrogen fertilizer production relies on carbon-intensive ammonia synthesis.",
    },
    plastics: {
      factor: 1.0,
      reason: "Petrochemical plastics and polymers carry full industrial carbon exposure.",
    },
  },
  manufacturing: {
    heavy_metals: {
      factor: 1.0,
      reason: "Smelting and blast-furnace steelmaking carry full industrial carbon exposure.",
    },
    building_materials: {
      factor: 0.9,
      reason: "Cement and clinker production carry high process carbon emissions.",
    },
    vehicle_heavy_machinery: {
      factor: 0.75,
      reason: "Heavy machinery assembly carries high steel and thermal-process emissions.",
    },
    vehicle_assembly: {
      factor: 0.6,
      reason: "Vehicle assembly carries moderate industrial emissions.",
    },
    consumer_goods: {
      factor: 0.45,
      reason: "Light consumer-goods manufacturing carries moderate energy emissions.",
    },
    electronics_manufacturing: {
      factor: 0.35,
      reason: "Clean-room electronics manufacturing carries lower direct carbon intensity.",
    },
    additive_manufacturing: {
      factor: 0.25,
      reason: "Additive manufacturing cuts material waste and thermal process emissions.",
    },
    autonomous_factory: {
      factor: 0.25,
      reason: "Electrified autonomous factories substantially lower direct emissions.",
    },
    humanoid_robotics: {
      factor: 0.2,
      reason: "Precision robotics plants run primarily on electric assembly lines.",
    },
  },
  logistics: {
    freight_only: {
      factor: 0.9,
      reason: "Heavy freight haulage carries high diesel and bunker-fuel emissions.",
    },
    full_service: {
      factor: 0.7,
      reason: "Full-service logistics blends transport with lower-carbon warehousing.",
    },
    orbital_logistics: {
      factor: 0.6,
      reason: "Orbital launch services carry concentrated propellant emissions.",
    },
    automated: {
      factor: 0.4,
      reason: "Automated logistics optimizes routes and cuts idle fleet fuel burn.",
    },
    autonomous_freight: {
      factor: 0.25,
      reason: "Electrified autonomous freight drastically cuts transport carbon emissions.",
    },
  },
  agriculture: {
    industrial: {
      factor: 0.8,
      reason: "Industrial agriculture relies heavily on diesel equipment and synthetic inputs.",
    },
    precision_ag: {
      factor: 0.3,
      reason: "Precision agriculture sharply cuts fertilizer runoff and tractor fuel burn.",
    },
    sustainable: {
      factor: 0.15,
      reason: "Regenerative and sustainable farming minimizes net agricultural emissions.",
    },
    vertical_farming: {
      factor: 0.1,
      reason: "Controlled indoor vertical farming runs on electric power with minimal emissions.",
    },
    cellular_agriculture: {
      factor: 0.1,
      reason: "Cellular agriculture avoids livestock methane and heavy field-fuel emissions.",
    },
  },
  construction: {
    infrastructure: {
      factor: 0.75,
      reason: "Civil infrastructure projects consume heavy concrete, asphalt, and steel.",
    },
    modular: {
      factor: 0.35,
      reason: "Modular prefabrication reduces site waste and heavy equipment fuel use.",
    },
    modular_construction: {
      factor: 0.3,
      reason: "Factory-built modular construction cuts concrete and site diesel emissions.",
    },
    printed_mass_timber: {
      factor: 0.15,
      reason: "Mass timber replaces carbon-heavy concrete and steel with low-carbon wood.",
    },
  },
  defense: {
    heavy_armor: {
      factor: 0.6,
      reason: "Heavy armor production relies on steel and heavy powertrains.",
    },
    munitions: {
      factor: 0.6,
      reason: "Munitions plants use energy-intensive metals and propellants.",
    },
    naval_systems: {
      factor: 0.6,
      reason: "Shipbuilding uses heavy steel fabrication and marine engines.",
    },
    missile_systems: {
      factor: 0.6,
      reason: "Propulsion and airframe fabrication carry moderate emissions.",
    },
    aerospace: {
      factor: 0.6,
      reason: "Aerospace manufacturing uses specialized alloys and jet fuel testing.",
    },
    drone_swarm: {
      factor: 0.2,
      reason: "Small electric autonomous systems carry low production emissions.",
    },
    directed_energy: {
      factor: 0.2,
      reason: "Solid-state optical systems carry low manufacturing emissions.",
    },
    cyber: {
      factor: 0.0,
      reason: "Cyber defense software operations are zero-emission and exempt.",
    },
  },
  real_estate: {
    green_building: {
      factor: 0.0,
      reason: "Net-zero green buildings qualify for full carbon tax exemption.",
    },
    proptech: {
      factor: 0.0,
      reason: "Digital property management platforms are exempt from carbon tax.",
    },
    autonomous_districts: {
      factor: 0.0,
      reason: "Zero-carbon autonomous districts qualify for full carbon tax exemption.",
    },
    agentic_property_operations: {
      factor: 0.0,
      reason: "Software-managed property operations carry negligible direct emissions.",
    },
    commercial: {
      factor: 0.25,
      reason: "Large commercial properties carry modest HVAC and building emissions.",
    },
  },
  telecommunications: {
    cloud: {
      factor: 0.25,
      reason: "Energy-intensive cloud data centers carry a low-carbon thermal surcharge.",
    },
    wireline: {
      factor: 0.05,
      reason: "Fixed wireline networks carry minimal direct emissions.",
    },
    mobile_5g: {
      factor: 0.05,
      reason: "Mobile networks carry minimal direct emissions.",
    },
    infrastructure: {
      factor: 0.05,
      reason: "Telecom network infrastructure carries minimal direct emissions.",
    },
    orbital_logistics: {
      factor: 0.1,
      reason: "Satellite constellations carry small launch-amortized emissions.",
    },
  },
  technology: {
    hardware: {
      factor: 0.15,
      reason: "Hardware fabrication carries a modest silicon and foundry footprint.",
    },
    ai_platforms: {
      factor: 0.15,
      reason: "Large AI compute clusters carry a modest data-center carbon surcharge.",
    },
    software: { factor: 0.0, reason: "Pure software development is exempt from carbon tax." },
    quantum_computing: { factor: 0.0, reason: "Quantum research labs are exempt from carbon tax." },
    agentic_services: { factor: 0.0, reason: "Digital agent services are exempt from carbon tax." },
    neural_interfaces: { factor: 0.0, reason: "Biomedical tech design is exempt from carbon tax." },
  },
};

export function carbonTierFromFactor(factor: number): {
  tier: CarbonIntensityTier;
  label: string;
} {
  if (factor <= 0) return { tier: "zero_emission", label: "Zero-emission (exempt)" };
  if (factor <= 0.35) return { tier: "low_carbon", label: "Low-carbon" };
  if (factor <= 0.7) return { tier: "moderate", label: "Moderate emissions" };
  return { tier: "high_carbon", label: "High-carbon" };
}

export function sectorDefaultCarbonFactor(sectorType: OperatingSectorType): number {
  return SECTOR_DEFAULT_CARBON[sectorType]?.factor ?? 0;
}

/**
 * Resolve the carbon intensity factor for an operating sector and its active
 * production method (pass `operatingMethodId(sector, currentTurn)` from the
 * shell so plants still building a green transition keep paying their old
 * method's rate until the build completes).
 */
export function sectorCarbonIntensity(
  sectorType: OperatingSectorType,
  methodId?: string | null
): CarbonIntensityAssessment {
  const baseline = SECTOR_DEFAULT_CARBON[sectorType] ?? {
    factor: 0,
    reason: "Sector is exempt from carbon taxation.",
  };
  const key = methodId?.trim() || "standard";
  const resolved = METHOD_CARBON_OVERRIDES[sectorType]?.[key] ?? baseline;
  const { tier, label } = carbonTierFromFactor(resolved.factor);
  return {
    factor: resolved.factor,
    baselineFactor: baseline.factor,
    tier,
    label,
    reason: resolved.reason,
  };
}

/**
 * Exhaustive list of method carbon profiles for documentation, UI legends, and tests.
 */
export function listSectorCarbonProfiles(): Array<{
  sectorType: OperatingSectorType;
  methodId: string;
  assessment: CarbonIntensityAssessment;
}> {
  const rows: Array<{
    sectorType: OperatingSectorType;
    methodId: string;
    assessment: CarbonIntensityAssessment;
  }> = [];
  for (const sectorType of Object.keys(SECTOR_DEFAULT_CARBON) as OperatingSectorType[]) {
    const overrides = METHOD_CARBON_OVERRIDES[sectorType] ?? {};
    const methodIds = new Set<string>(["standard", ...Object.keys(overrides)]);
    for (const methodId of methodIds) {
      rows.push({
        sectorType,
        methodId,
        assessment: sectorCarbonIntensity(sectorType, methodId),
      });
    }
  }
  return rows;
}
