import type { CountryBucketLabels } from "@/lib/demographics/bucketLabelScaffolding";
import { AGE_EN, DIMS_EN, INCOME_EN, URBAN_EN } from "@/lib/demographics/bucketLabelScaffolding";

export const SA_BUCKET_LABELS: CountryBucketLabels = {
  dims: DIMS_EN,
  buckets: {
    ethnicity: {
      najdi_central: "Najdi central",
      hejazi_west: "Hejazi west",
      eastern_gulf: "Eastern Gulf",
      southern_northern: "Southern and northern",
    },
    age: AGE_EN,
    education: {
      primary_or_below: "Primary or below",
      secondary: "Secondary",
      vocational: "Vocational",
      university: "University",
    },
    income: INCOME_EN,
    urbanization: URBAN_EN,
  },
};
