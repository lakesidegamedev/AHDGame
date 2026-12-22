/**
 * @vitest-environment happy-dom
 */
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import enProfile from "../../messages/en/profile.json";
import { ProfileAchievements } from "./ProfileAchievements";

const fetchJson = vi.fn();
vi.mock("@/lib/observability/fetchJson", () => ({
  fetchJson: (...args: unknown[]) => fetchJson(...args),
}));

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    className,
  }: {
    children: React.ReactNode;
    href: string;
    className?: string;
  }) => (
    <a href={href} className={className}>
      {children}
    </a>
  ),
}));

const earned = {
  id: "a1",
  slug: "founding-father",
  name: "Founding Father",
  description: "Joined in the first week.",
  icon: "FlaskConical",
  category: "milestone",
  earnedAt: "2026-09-01T00:00:00.000Z",
  rarity: 30,
  isHighlighted: false,
  earned: true,
  isHidden: false,
  order: 1,
};

function renderAchievements(isOwnProfile = true) {
  return render(
    <NextIntlClientProvider locale="en" messages={enProfile}>
      <ProfileAchievements
        characterId="c1"
        characterHref="/character/1"
        isOwnProfile={isOwnProfile}
      />
    </NextIntlClientProvider>
  );
}

describe("ProfileAchievements", () => {
  beforeEach(() => {
    fetchJson.mockReset();
  });

  it("renders its heading once, with no card frame around the tiles", async () => {
    fetchJson.mockResolvedValue({
      highlighted: [],
      allAchievements: [earned],
      totalEarned: 1,
      totalAchievements: 58,
    });
    const { container } = renderAchievements();

    await waitFor(() => expect(screen.getAllByText("Founding Father").length).toBeGreaterThan(0));
    expect(screen.getAllByRole("heading", { name: "Achievements" })).toHaveLength(1);
    expect(container.querySelector(".rounded-2xl")).toBeNull();
    expect(container.innerHTML).not.toContain("font-[var(--font-serif)]");
    expect(screen.getByText("1/58")).toBeTruthy();
    expect(screen.getByRole("link", { name: "View all achievements" }).getAttribute("href")).toBe(
      "/character/1/achievements"
    );
  });

  it("says how many achievements the whole account has when this character has fewer", async () => {
    fetchJson.mockResolvedValue({
      highlighted: [],
      allAchievements: [earned],
      totalEarned: 1,
      accountTotalEarned: 49,
      totalAchievements: 67,
    });
    renderAchievements();

    await waitFor(() => expect(screen.getByText("1/67")).toBeTruthy());
    expect(screen.getByText(/49 across all of this player's characters/)).toBeTruthy();
  });

  it("offers highlight editing only on the player's own profile", async () => {
    fetchJson.mockResolvedValue({
      highlighted: [],
      allAchievements: [earned],
      totalEarned: 1,
      totalAchievements: 58,
    });
    const own = renderAchievements(true);
    await waitFor(() => expect(screen.getByText("Edit highlights")).toBeTruthy());
    own.unmount();

    renderAchievements(false);
    await waitFor(() => expect(screen.getAllByText("Founding Father").length).toBeGreaterThan(0));
    expect(screen.queryByText("Edit highlights")).toBeNull();
  });

  it("does not list locked badges in the showcase while the counter reads zero", async () => {
    fetchJson.mockResolvedValue({
      highlighted: [],
      allAchievements: [{ ...earned, earned: false, earnedAt: null }],
      totalEarned: 0,
      totalAchievements: 67,
    });
    renderAchievements();

    await waitFor(() => expect(screen.getByText("0/67")).toBeTruthy());
    expect(screen.queryByText("Founding Father")).toBeNull();
    expect(screen.getByText("No achievements earned yet.")).toBeTruthy();
  });

  it("names the earlier character on an award earned under another name", async () => {
    fetchJson.mockResolvedValue({
      highlighted: [],
      allAchievements: [{ ...earned, earnedAs: "Ronald Reagan" }],
      totalEarned: 1,
      totalAchievements: 67,
    });
    renderAchievements();

    await waitFor(() => expect(screen.getAllByText("Earned as Ronald Reagan").length).toBe(1));
  });

  it("adds no earned-as line when the award was earned under this name", async () => {
    fetchJson.mockResolvedValue({
      highlighted: [],
      allAchievements: [{ ...earned, earnedAs: null }],
      totalEarned: 1,
      totalAchievements: 67,
    });
    renderAchievements();

    await waitFor(() => expect(screen.getByText("1/67")).toBeTruthy());
    expect(screen.queryByText(/Earned as/)).toBeNull();
  });

  it("counts the earned badges it lists", async () => {
    fetchJson.mockResolvedValue({
      highlighted: [],
      allAchievements: [earned],
      totalEarned: 0,
      totalAchievements: 67,
    });
    renderAchievements();

    await waitFor(() => expect(screen.getByText("1/67")).toBeTruthy());
  });

  it("renders 8-bit SVG sprites and shows earning character and date on the profile", async () => {
    fetchJson.mockResolvedValue({
      highlighted: [],
      allAchievements: [
        {
          ...earned,
          slug: "alpha_tester",
          icon: "pixel_alpha_flask",
          earnedBy: "Alex Carter",
          earnedAs: null,
        },
      ],
      totalEarned: 1,
      totalAchievements: 100,
    });
    const { container } = renderAchievements();

    await waitFor(() =>
      expect(screen.getAllByText("Earned by Alex Carter").length).toBeGreaterThan(0)
    );
    expect(screen.queryByText(/Earned as/)).toBeNull();
    expect(container.querySelector('svg[viewBox="0 0 16 16"]')).not.toBeNull();
  });
});
