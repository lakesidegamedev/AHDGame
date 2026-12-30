/**
 * Soviet Union (RU) Cabinet positions — Council of Ministers of the USSR.
 * The Premier (Chairman of the Council of Ministers) appoints ministers
 * directly from Supreme Soviet deputies (spec §3, D7).
 *
 * Accepted abstractions (recorded in the design doc for the wiki phase):
 * a single First Deputy Chairman vs the real four; one Machine Building and
 * Heavy Industry portfolio vs many sectoral ministries; the Gosbank liaison
 * seat (the CN PBoC-liaison pattern) although Gosbank sat under the Finance
 * Ministry in this era; and 16 seats vs the real 50+ member Council.
 *
 * Year gating: the roster is 1953-authentic and valid for the whole Soviet
 * span, so every seat is perpetual; only the premier's title changes when the
 * Council of Ministers became the Cabinet of Ministers (1991 band). A
 * the 1992 names match postCommandCabinet.ts, which also rewords the levers.
 */
export const RU_CABINET_POSITIONS = [
  {
    id: "premier",
    name: "Chairman of the Council of Ministers",
    order: 0,
    isHeadOfGovernment: true,
    yearEnabled: 1775,
    namesByYear: [
      { from: 1775, name: "Chairman of the Council of Ministers" },
      { from: 1991, name: "Prime Minister of the USSR" },
      { from: 1992, name: "Prime Minister" },
    ],
  },
  {
    id: "first_deputy_premier",
    name: "First Deputy Chairman",
    order: 1,
    yearEnabled: 1775,
    namesByYear: [{ from: 1992, name: "First Deputy Prime Minister" }],
  },
  {
    id: "minister_of_foreign_affairs",
    name: "Minister of Foreign Affairs",
    order: 2,
    yearEnabled: 1775,
  },
  { id: "minister_of_defence", name: "Minister of Defence", order: 3, yearEnabled: 1775 },
  { id: "minister_of_finance", name: "Minister of Finance", order: 4, yearEnabled: 1775 },
  {
    id: "minister_of_internal_affairs",
    name: "Minister of Internal Affairs",
    order: 5,
    yearEnabled: 1775,
  },
  {
    id: "chairman_of_gosplan",
    name: "Chairman of the State Planning Committee (Gosplan)",
    order: 6,
    yearEnabled: 1775,
    namesByYear: [{ from: 1992, name: "Minister of Economic Development" }],
  },
  {
    id: "gosbank_liaison",
    name: "Council Liaison to Gosbank",
    order: 7,
    yearEnabled: 1775,
    namesByYear: [{ from: 1992, name: "Cabinet Liaison to the Central Bank" }],
  },
  {
    id: "minister_of_foreign_trade",
    name: "Minister of Foreign Trade",
    order: 8,
    yearEnabled: 1775,
  },
  {
    id: "minister_of_internal_trade",
    name: "Minister of Internal Trade",
    order: 9,
    yearEnabled: 1775,
    namesByYear: [{ from: 1992, name: "Minister of Trade and Consumer Affairs" }],
  },
  { id: "minister_of_agriculture", name: "Minister of Agriculture", order: 10, yearEnabled: 1775 },
  {
    id: "minister_of_machine_building",
    name: "Minister of Machine Building and Heavy Industry",
    order: 11,
    yearEnabled: 1775,
    namesByYear: [{ from: 1992, name: "Minister of Industry and Energy" }],
  },
  {
    id: "minister_of_railways",
    name: "Minister of Railways",
    order: 12,
    yearEnabled: 1775,
    namesByYear: [{ from: 1992, name: "Minister of Transport" }],
  },
  { id: "minister_of_culture", name: "Minister of Culture", order: 13, yearEnabled: 1775 },
  { id: "minister_of_health", name: "Minister of Health", order: 14, yearEnabled: 1775 },
  {
    id: "minister_of_higher_education",
    name: "Minister of Higher Education",
    order: 15,
    yearEnabled: 1775,
    namesByYear: [{ from: 1992, name: "Minister of Science and Higher Education" }],
  },
  {
    id: "director_of_intelligence",
    name: "Minister of State Security",
    order: 16,
    yearEnabled: 1775,
    namesByYear: [
      { from: 1775, name: "Minister of State Security" },
      { from: 1954, name: "Chairman of the Committee for State Security" },
      { from: 1992, name: "Director of the Security Service" },
    ],
  },
] as const;
