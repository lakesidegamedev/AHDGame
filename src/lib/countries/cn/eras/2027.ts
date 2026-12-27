import type { CountryEraOverride } from "../../contract";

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
    partyRoleLabels: {
      chair: "General Secretary",
      viceChair: "Deputy General Secretary",
      committee: "Secretariat",
    },
    officeTypes: [
      {
        key: "premier",
        label: "Premier",
        labelPlural: "Premiers",
        isExecutive: true,
        isSubNational: false,
        termYears: 5,
        actionBonus: 4,
        partyStrengthWeight: 1,
      },
      {
        key: "president",
        label: "General Secretary & President",
        labelPlural: "General Secretaries & Presidents",
        isExecutive: true,
        isHeadOfState: true,
        isSubNational: false,
        actionBonus: 5,
        partyStrengthWeight: 1,
      },
      {
        key: "npcDelegate",
        label: "NPC Delegate",
        labelPlural: "NPC Delegates",
        chamberKey: "npc",
        isExecutive: false,
        isSubNational: false,
        termYears: 5,
        actionBonus: 1,
        partyStrengthWeight: 0.85,
      },
      {
        key: "peoplesCongress",
        label: "Provincial Delegate",
        labelPlural: "Provincial Delegates",
        chamberKey: "peoplesCongress",
        isExecutive: false,
        isSubNational: true,
        termYears: 5,
        actionBonus: 1,
        partyStrengthWeight: 0.75,
      },
      {
        key: "governor",
        label: "Governor",
        labelPlural: "Governors",
        isExecutive: false,
        isSubNational: true,
        termYears: 5,
        actionBonus: 2,
        partyStrengthWeight: 1,
      },
      {
        key: "centralBankChair",
        label: "Governor of the PBoC",
        labelPlural: "Governors of the PBoC",
        isExecutive: false,
        isSubNational: false,
        termYears: 5,
        actionBonus: 3,
        partyStrengthWeight: 0,
      },
    ],
    heroImage: "/static/heroes/countries/cn.webp",
    descriptor:
      "A unitary state led by the General Secretary of the Chinese Communist Party, serving concurrently as President alongside the Premier, State Council, and 2,980-seat National People's Congress.",
  },
};
