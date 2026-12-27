import type { CountryEraOverride } from "../../contract";
import { CN_CONFIG } from "../institutionsFacts";

/**
 * CN, 2027.
 *
 * Explicitly surfaces the General Secretary of the Chinese Communist Party as
 * paramount leader and head of state (synced from `rulingPartyId: 1` via
 * `partyChairSync`) alongside the Premier and State Council. Pre-2027 presets
 * keep the base `CN_CONFIG` untouched.
 */
export const CN_2027: CountryEraOverride = {
  preset: "2027-default",
  config: {
    rulingPartyId: 1,
    headOfStateSelection: "partyChairSync",
    headOfStateTitle: "General Secretary & President",
    partyRoleLabels: CN_CONFIG.partyRoleLabels,
    officeTypes: CN_CONFIG.officeTypes.map((office) =>
      office.key === "president"
        ? {
            ...office,
            label: "General Secretary & President",
            labelPlural: "General Secretaries & Presidents",
            actionBonus: 5,
            partyStrengthWeight: 1,
          }
        : office
    ),
    heroImage: "/static/heroes/countries/cn.webp",
    descriptor:
      "A unitary state led by the General Secretary of the Chinese Communist Party, serving concurrently as President alongside the Premier, State Council, and 2,980-seat National People's Congress.",
  },
};
