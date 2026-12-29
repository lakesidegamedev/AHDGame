import type { CountryBucketLabels } from "@/lib/demographics/bucketLabelScaffolding";
import { AGE_EN, DIMS_EN, INCOME_EN, URBAN_EN } from "@/lib/demographics/bucketLabelScaffolding";

export const AU_BUCKET_LABELS: CountryBucketLabels = {
  dims: DIMS_EN,
  buckets: {
    ethnicity: {
      anglo_celtic: "Anglo-Celtic",
      asian_australian: "Asian Australian",
      indigenous: "Indigenous",
      other_background: "Other backgrounds",
    },
    age: AGE_EN,
    education: {
      no_certificate: "No certificate",
      high_school: "High school",
      vocational: "Vocational",
      university: "University",
    },
    income: INCOME_EN,
    urbanization: URBAN_EN,
  },
};
