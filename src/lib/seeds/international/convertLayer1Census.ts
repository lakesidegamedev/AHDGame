import type { CountryLayer1Model } from "./types";

type NumericDimensions<T> = { [D in keyof T]: { [K in keyof T[D]]: number } };

/** View numeric census interfaces as indexed records without copying their data. */
export function censusRecords<T extends NumericDimensions<T>>(
  census: Record<string, T>
): CountryLayer1Model["census"] {
  return census;
}

type Layer1Census = Record<"ethnicity" | "age" | "education" | "income" | "urbanization", object>;

/** Create region wrappers while retaining the original dimension records. */
export function convertLayer1Census<T extends Layer1Census & NumericDimensions<T>>(
  raw: Record<string, T>
): CountryLayer1Model["census"] {
  return Object.fromEntries(
    Object.entries(censusRecords(raw)).map(([regionId, layer1]) => [
      regionId,
      {
        ethnicity: layer1.ethnicity,
        age: layer1.age,
        education: layer1.education,
        income: layer1.income,
        urbanization: layer1.urbanization,
      },
    ])
  );
}
