import type { CountryBucketLabels } from "@/lib/demographics/bucketLabelScaffolding";
import { AGE_EN, DIMS_EN, INCOME_EN, URBAN_EN } from "@/lib/demographics/bucketLabelScaffolding";

export const TW_BUCKET_LABELS: CountryBucketLabels = {
  dims: DIMS_EN,
  buckets: {
    ethnicity: {
      hoklo: "Hoklo",
      hakka: "Hakka",
      mainland_origin: "Mainland origin",
      indigenous_other: "Indigenous and other",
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
