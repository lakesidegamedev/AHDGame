import { describe, expect, it } from "vitest";
import { chooseNppAppointmentVote, chooseNppNoConfidenceVote } from "./nppVoting";

const governingParties = new Set(["1", "2"]);

describe("NPP appointment votes", () => {
  it("backs qualified parties and abstains otherwise on ordinary appointments", () => {
    expect(chooseNppAppointmentVote("2", undefined, governingParties)).toBe("aye");
    expect(chooseNppAppointmentVote("3", undefined, governingParties)).toBeNull();
  });

  it("opposes the incumbent unless the party is in the supporting bloc or abstains", () => {
    expect(chooseNppAppointmentVote("1", undefined, governingParties, true)).toBe("aye");
    expect(chooseNppAppointmentVote("3", undefined, governingParties, true)).toBe("nay");
    expect(chooseNppAppointmentVote("3", undefined, governingParties, true, ["3"])).toBeNull();
    expect(chooseNppAppointmentVote(null, undefined, governingParties, true)).toBeNull();
  });

  it("follows the party whip before party defaults and confidence abstention", () => {
    expect(chooseNppAppointmentVote("1", "against", governingParties)).toBe("nay");
    expect(chooseNppAppointmentVote("3", "for", governingParties, true, ["3"])).toBe("aye");
  });
});

describe("NPP no-confidence votes", () => {
  it("opposes removing the government from the governing benches and backs it from opposition", () => {
    expect(chooseNppNoConfidenceVote("2", undefined, governingParties)).toBe("nay");
    expect(chooseNppNoConfidenceVote("3", undefined, governingParties)).toBe("aye");
    expect(chooseNppNoConfidenceVote(undefined, undefined, governingParties)).toBeNull();
  });

  it("follows a whip even when it goes against the default", () => {
    expect(chooseNppNoConfidenceVote("1", "for", governingParties)).toBe("aye");
    expect(chooseNppNoConfidenceVote("3", "against", governingParties)).toBe("nay");
  });
});
