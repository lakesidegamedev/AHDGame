import type { MetricConfig } from "./cabinetMechanicsTypes";

export const ENVIRONMENT_CABINET_METRICS: {
  nationalMetrics: MetricConfig[];
  regionalMetrics: MetricConfig[];
} = {
  nationalMetrics: [
    {
      category: "environment",
      metricId: "airQuality",
      label: "Air Quality",
      format: "index",
      higherIsBetter: false,
    },
    {
      category: "environment",
      metricId: "renewableEnergy",
      label: "Renewable Energy",
      format: "percent",
      higherIsBetter: true,
    },
    {
      category: "environment",
      metricId: "carbonEmissions",
      label: "Carbon Emissions",
      format: "number",
      higherIsBetter: false,
    },
  ],
  regionalMetrics: [
    {
      category: "environment",
      metricId: "airQuality",
      label: "Air Quality",
      format: "index",
      higherIsBetter: false,
    },
    {
      category: "environment",
      metricId: "renewableEnergy",
      label: "Renewable Energy",
      format: "percent",
      higherIsBetter: true,
    },
  ],
};
