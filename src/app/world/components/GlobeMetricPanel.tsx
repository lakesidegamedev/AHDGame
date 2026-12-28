"use client";

import type { MetricCategoryId } from "@/lib/db/types/stateMetrics";
import { TIER_COLORS, TIER_LABELS } from "@/components/landing/countryTiers";
import { GLOBE_BORDER_PALETTE } from "../politicalMapColors";
import { buildBlocPalette, type MapBlocStyle } from "../worldBlocs";

const DEFAULT_BLOC_PALETTE = buildBlocPalette([]);

/** Category display info */
const CATEGORY_INFO: Record<MetricCategoryId, { name: string }> = {
  economic: { name: "Economic" },
  education: { name: "Education" },
  healthcare: { name: "Healthcare" },
  infrastructure: { name: "Infrastructure" },
  publicSafety: { name: "Public Safety" },
  environment: { name: "Environment" },
  social: { name: "Social" },
  governance: { name: "Governance" },
  population: { name: "Population" },
  mediaInformation: { name: "Media" },
};

/** Short display names for metrics */
const METRIC_NAMES: Record<string, string> = {
  unemploymentRate: "Unemployment",
  medianIncome: "Median Income",
  gdpGrowth: "GDP Growth",
  povertyRate: "Poverty Rate",
  costOfLiving: "Cost of Living",
  smallBusinessFormation: "Small Biz Formation",
  highSchoolGradRate: "HS Graduation",
  testPerformance: "Test Performance",
  educationSpending: "Education Spending",
  literacyRate: "Literacy Rate",
  workforceSkill: "Workforce Skill",
  uninsuredRate: "Uninsured Rate",
  affordabilityIndex: "Affordability",
  physicianRate: "Physicians/Capita",
  lifeExpectancy: "Life Expectancy",
  preventableMortality: "Preventable Mortality",
  publicHealthPreparedness: "Health Preparedness",
  roadCondition: "Road Condition",
  broadbandAccess: "Broadband Access",
  publicTransit: "Public Transit",
  waterQuality: "Water Quality",
  powerGridReliability: "Power Grid",
  infrastructureInvestmentGap: "Infra Gap",
  crimeRate: "Crime Rate",
  violentCrimeRate: "Violent Crime",
  policePerCapita: "Police/Capita",
  incarcerationRate: "Incarceration",
  recidivismRate: "Recidivism",
  publicSafetyConfidence: "Safety Confidence",
  airQuality: "Air Quality",
  renewableEnergy: "Renewables",
  carbonEmissions: "Carbon Emissions",
  recyclingRate: "Recycling",
  climateResilience: "Climate Resilience",
  protectedLand: "Protected Land",
  socialMobility: "Social Mobility",
  incomeInequality: "Inequality",
  homelessnessRate: "Homelessness",
  foodInsecurity: "Food Insecurity",
  civicParticipation: "Civic Participation",
  socialCohesion: "Social Cohesion",
  governmentTransparency: "Transparency",
  budgetBalance: "Budget Balance",
  corruptionIndex: "Corruption",
  voterTurnout: "Voter Turnout",
  publicTrust: "Public Trust",
  populationGrowth: "Pop. Growth",
  urbanizationRate: "Urbanization",
  medianAge: "Median Age",
  migrationRate: "Migration Rate",
  mediaPolarization: "Polarization",
  disinformationRisk: "Disinfo Risk",
  pressFreedom: "Press Freedom",
  socialMediaSentiment: "Social Sentiment",
  newsTrust: "News Trust",
};

import type { MetricFilter } from "@/lib/world/metricFilter";
export type { MetricFilter };

interface GlobeMetricPanelProps {
  filter: MetricFilter;
  onFilterChange: (filter: MetricFilter) => void;
  availableCategories: MetricCategoryId[];
  availableMetrics: Record<string, string[]>;
  /**
   * Whether this world has preset or player-founded Blocs. Without one, the
   * map stays in tier colors and must not show a misleading Bloc legend.
   */
  blocsAvailable: boolean;
  blocPalette?: Readonly<Record<string, MapBlocStyle>>;
}

export default function GlobeMetricPanel({
  filter,
  onFilterChange,
  availableCategories,
  availableMetrics,
  blocsAvailable,
  blocPalette = DEFAULT_BLOC_PALETTE,
}: GlobeMetricPanelProps) {
  const selectedCategory =
    filter.type === "category"
      ? filter.categoryId
      : filter.type === "metric"
        ? filter.categoryId
        : null;

  return (
    <div className="absolute bottom-4 left-4 right-4 z-10 pointer-events-none flex justify-center">
      <div className="pointer-events-auto max-w-3xl w-full bg-card rounded-xl border border-card-border shadow-lg overflow-hidden">
        {/* Top row: quick filters. Wraps on wider screens so no filter hides
            past the edge with no scroll cue; a phone keeps one swipeable row. */}
        <div className="scroll-cue-x flex items-center gap-1 gap-y-1.5 px-3 py-2 border-b border-card-border overflow-x-auto scrollbar-none sm:flex-wrap sm:overflow-visible">
          {blocsAvailable && (
            <FilterChip
              label="Blocs"
              active={filter.type === "blocs"}
              onClick={() => onFilterChange({ type: "blocs" })}
            />
          )}
          <FilterChip
            label="Political"
            active={filter.type === "none"}
            onClick={() => onFilterChange({ type: "none" })}
          />
          <FilterChip
            label="Posture"
            active={filter.type === "posture"}
            onClick={() => onFilterChange({ type: "posture" })}
          />
          <FilterChip
            label="Government"
            active={filter.type === "governingStyle"}
            onClick={() => onFilterChange({ type: "governingStyle" })}
          />
          <FilterChip
            label="Overall"
            active={filter.type === "overall"}
            onClick={() => onFilterChange({ type: "overall" })}
          />
          <div className="w-px h-5 bg-card-border mx-1 shrink-0" />
          {availableCategories.map((cat) => {
            const info = CATEGORY_INFO[cat];
            return (
              <FilterChip
                key={cat}
                label={info?.name ?? cat}
                active={selectedCategory === cat}
                onClick={() => onFilterChange({ type: "category", categoryId: cat })}
              />
            );
          })}
          <div className="w-px h-5 bg-card-border mx-1 shrink-0" />
          <FilterChip
            label="Party"
            active={filter.type === "party"}
            onClick={() => onFilterChange({ type: "party" })}
          />
          <FilterChip
            label="Corps"
            active={filter.type === "corps"}
            onClick={() => onFilterChange({ type: "corps" })}
          />
          <FilterChip
            label="Wars"
            active={filter.type === "wars"}
            onClick={() => onFilterChange({ type: "wars" })}
          />
          <FilterChip
            label="Sanctions"
            active={filter.type === "sanctions"}
            onClick={() => onFilterChange({ type: "sanctions" })}
          />
        </div>

        {(filter.type === "wars" || filter.type === "sanctions") && (
          <div className="flex items-center gap-3 px-3 py-2 overflow-x-auto scrollbar-none">
            {(filter.type === "wars"
              ? [{ key: "war", label: "Active belligerent", color: "rgba(220, 38, 38, 0.85)" }]
              : [
                  { key: "target", label: "Sanctioned target", color: "rgba(234, 88, 12, 0.85)" },
                  {
                    key: "source",
                    label: "Enforcing sanctions",
                    color: "rgba(59, 130, 246, 0.72)",
                  },
                  { key: "both", label: "Both", color: "rgba(168, 85, 247, 0.82)" },
                ]
            ).map((entry) => (
              <span key={entry.key} className="flex items-center gap-1.5 shrink-0">
                <span
                  className="w-2.5 h-2.5 rounded-sm border border-card-border"
                  style={{ backgroundColor: entry.color }}
                />
                <span className="whitespace-nowrap text-body-sm text-muted">{entry.label}</span>
              </span>
            ))}
          </div>
        )}

        {/* Legend for the structural modes — the metric heatmaps carry their
            own meaning in the tooltip and don't need a key. */}
        {(filter.type === "blocs" ||
          filter.type === "none" ||
          filter.type === "posture" ||
          filter.type === "governingStyle") && (
          <div className="flex items-center gap-3 px-3 py-2 overflow-x-auto scrollbar-none">
            {filter.type === "none" ? (
              <>
                <span className="flex items-center gap-1.5 shrink-0">
                  <span
                    className="w-3.5 h-2.5 rounded-sm border-2 bg-card-elevated"
                    style={{ borderColor: GLOBE_BORDER_PALETTE.playerPeace }}
                  />
                  <span className="whitespace-nowrap text-body-sm text-muted">Player</span>
                </span>
                <span className="flex items-center gap-1.5 shrink-0">
                  <span
                    className="w-3.5 h-2.5 rounded-sm border-2 border-dashed bg-card-elevated"
                    style={{ borderColor: GLOBE_BORDER_PALETTE.playerWar }}
                  />
                  <span className="whitespace-nowrap text-body-sm text-muted">Player at war</span>
                </span>
                <span className="flex items-center gap-1.5 shrink-0">
                  <span
                    className="w-3.5 h-2.5 rounded-sm border-2 border-dashed bg-card-elevated"
                    style={{ borderColor: GLOBE_BORDER_PALETTE.aiWar }}
                  />
                  <span className="whitespace-nowrap text-body-sm text-muted">
                    Non-player at war
                  </span>
                </span>
                <span className="flex items-center gap-1.5 shrink-0">
                  <span
                    className="w-2.5 h-2.5 rounded-sm border"
                    style={{
                      backgroundColor: "#6698db",
                      borderColor: GLOBE_BORDER_PALETTE.normal,
                    }}
                  />
                  <span className="whitespace-nowrap text-body-sm text-muted">
                    Political colors
                  </span>
                </span>
              </>
            ) : (
              Object.entries(blocPalette).map(([key, style]) => (
                <span key={key} className="flex items-center gap-1.5 shrink-0">
                  <span
                    className="w-2.5 h-2.5 rounded-sm border border-card-border"
                    style={{ backgroundColor: style.fill }}
                  />
                  <span className="whitespace-nowrap text-body-sm text-muted">{style.label}</span>
                </span>
              ))
            )}
            {filter.type !== "none" && (
              <span className="flex items-center gap-1.5 shrink-0">
                <span
                  className="w-2.5 h-2.5 rounded-sm border border-card-border"
                  style={{ backgroundColor: TIER_COLORS.background }}
                />
                <span className="whitespace-nowrap text-body-sm text-muted">
                  {TIER_LABELS.background}
                </span>
              </span>
            )}
          </div>
        )}

        {/* Bottom row: metrics within selected category */}
        {selectedCategory && availableMetrics[selectedCategory] && (
          <div className="flex items-center gap-1 px-3 py-2 overflow-x-auto scrollbar-none">
            <FilterChip
              label={`All ${CATEGORY_INFO[selectedCategory]?.name ?? selectedCategory}`}
              active={filter.type === "category"}
              onClick={() => onFilterChange({ type: "category", categoryId: selectedCategory })}
              small
            />
            <div className="w-px h-4 bg-card-border mx-0.5 shrink-0" />
            {availableMetrics[selectedCategory].map((metricId) => (
              <FilterChip
                key={metricId}
                label={METRIC_NAMES[metricId] ?? metricId}
                active={
                  filter.type === "metric" &&
                  filter.categoryId === selectedCategory &&
                  filter.metricId === metricId
                }
                onClick={() =>
                  onFilterChange({ type: "metric", categoryId: selectedCategory, metricId })
                }
                small
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function FilterChip({
  label,
  active,
  onClick,
  small,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
  small?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      className={`shrink-0 whitespace-nowrap rounded-md text-body-sm font-medium transition-colors ${
        small ? "px-2 py-0.5" : "px-2.5 py-1"
      } ${
        active
          ? "bg-primary/20 text-red-300 border border-primary/30"
          : "text-muted hover:text-foreground hover:bg-card-elevated border border-transparent"
      }`}
    >
      {label}
    </button>
  );
}
