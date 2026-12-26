/**
 * @vitest-environment happy-dom
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { CandidateFile } from "./CandidateFile";
import type { PickedImage } from "./useImagePick";
import type { CompassPoint } from "@/lib/registration/alignment";

const noopImage: PickedImage = {
  file: null,
  previewUrl: null,
  error: null,
  pick: () => {},
  clear: () => {},
};

const REPORTED_MISMATCH: CompassPoint = { economic: 0.3, social: 1.2 };

const MAIN_PARTIES = [
  { id: "lab", name: "Labour Party", economicPosition: -2, socialPosition: -1, memberCount: 20 },
  {
    id: "con",
    name: "Conservative Party",
    economicPosition: 2,
    socialPosition: 2,
    memberCount: 30,
  },
];

function renderCandidateFile(
  regionName: string,
  electorate: CompassPoint,
  parties?: typeof MAIN_PARTIES
) {
  return render(
    <CandidateFile
      name="Test Candidate"
      countryName="United Kingdom"
      countryFlagUrl={null}
      regionName={regionName}
      electorate={electorate}
      partyName={null}
      partyAbbreviation={null}
      partyColor={null}
      partyId={null}
      partyCountryId={null}
      partyPoint={null}
      position={{ economic: 0, social: 0 }}
      demographics={{ race: "", gender: "", education: "", wealth: "" }}
      startingCapital={null}
      requirements={[]}
      isSubmitting={false}
      portrait={noopImage}
      header={noopImage}
      parties={parties}
    />
  );
}

afterEach(() => {
  cleanup();
});

describe("CandidateFile electorate lean display", () => {
  it("shows only the coarse median voter lean label without exact axis coordinates", () => {
    renderCandidateFile("Reported region", REPORTED_MISMATCH);
    const leanText = screen.getByText("Median Voter Lean: Center Right");
    expect(leanText).toBeTruthy();
    expect(screen.queryByText(/Electoral lean/)).toBeNull();
    expect(screen.queryByText(/Economic:/)).toBeNull();
    expect(within(leanText.parentElement!).queryByText(/Social:/)).toBeNull();
    expect(screen.queryByText(/Distance to Reported region voters/)).toBeNull();
  });

  it("shows only the coarse median voter lean label regardless of country party list", () => {
    renderCandidateFile("Reported region", { economic: 1.5, social: 1.5 }, MAIN_PARTIES);
    const leanText = screen.getByText("Median Voter Lean: Center Right");
    expect(leanText).toBeTruthy();
    expect(screen.queryByText(/Electoral lean/)).toBeNull();
    expect(screen.queryByText(/Economic:/)).toBeNull();
    expect(within(leanText.parentElement!).queryByText(/Social:/)).toBeNull();
  });
});
