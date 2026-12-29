import type { HistoricalSeat } from "@/lib/seats/historicalSeat";

// Second Republic: the party that won most state governorships in each zone in
// the July 1979 elections. NW: PRP took Kano and Kaduna, NPN Sokoto. NE: GNPP
// took Borno and Gongola, NPN Bauchi. NC: NPN three of four. SS: NPN two of
// three. UPN swept the South-West and NPP the South-East.
export const NG_GOVERNORS_1979: HistoricalSeat[] = [
  { state: "NORTH_WEST", officeType: "governor", party: "ng_prp" },
  { state: "NORTH_EAST", officeType: "governor", party: "ng_gnpp" },
  { state: "NORTH_CENTRAL", officeType: "governor", party: "ng_npn" },
  { state: "SOUTH_WEST", officeType: "governor", party: "ng_upn" },
  { state: "SOUTH_SOUTH", officeType: "governor", party: "ng_npn" },
  { state: "SOUTH_EAST", officeType: "governor", party: "ng_npp" },
];
