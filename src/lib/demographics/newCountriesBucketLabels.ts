import type { CountryBucketLabels } from "./bucketLabelScaffolding";
import { AGE_EN, DIMS_EN, INCOME_EN, URBAN_EN } from "./bucketLabelScaffolding";

/** Native bucket labels for the newly seeded core countries; no country-folder runtime import is needed. */
export const IN_BUCKET_LABELS: CountryBucketLabels = {
  dims: DIMS_EN,
  buckets: {
    ethnicity: {
      indo_aryan: "Indo-Aryan",
      dravidian: "Dravidian",
      tibeto_burman: "Tibeto-Burman",
      austroasiatic_other: "Austroasiatic and other",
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

export const KR_BUCKET_LABELS: CountryBucketLabels = {
  dims: DIMS_EN,
  buckets: {
    ethnicity: {
      capital_metro: "Capital metro",
      yeongnam: "Yeongnam",
      honam: "Honam",
      chungcheong_other: "Chungcheong and other",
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

export const IR_BUCKET_LABELS: CountryBucketLabels = {
  dims: DIMS_EN,
  buckets: {
    ethnicity: {
      persian_central: "Persian central",
      azeri_northwestern: "Azeri northwest",
      khuzestani_gulf: "Khuzestani Gulf",
      khorasan_eastern: "Khorasan east",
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

export const MX_BUCKET_LABELS: CountryBucketLabels = {
  dims: DIMS_EN,
  buckets: {
    ethnicity: {
      central_mestizo: "Central mestizo",
      northern_border: "Northern border",
      bajio_western: "Bajio west",
      indigenous_southern: "Indigenous south",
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

export const ZA_BUCKET_LABELS: CountryBucketLabels = {
  dims: DIMS_EN,
  buckets: {
    ethnicity: {
      gauteng_metro: "Gauteng metro",
      zulu_kzn: "Zulu KZN",
      cape_diverse: "Cape diverse",
      xhosa_eastern: "Xhosa east",
      northern_interior: "Northern interior",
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
