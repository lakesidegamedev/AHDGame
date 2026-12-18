/** @vitest-environment happy-dom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ProfileBorderPicker } from "./ProfileBorderPicker";

vi.mock("next/link", () => ({
  default: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock("next/image", () => ({
  default: (props: Record<string, unknown>) => (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={String(props.src ?? "")} alt={String(props.alt ?? "")} />
  ),
}));

vi.mock("@/lib/ui/holidaySeason", () => ({
  useHolidaySeason: () => false,
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function mockUser(user: Record<string, unknown>) {
  const patches: unknown[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/auth/me") {
      return new Response(JSON.stringify({ user }), { status: 200 });
    }
    if (url === "/api/settings/patreon" && init?.method === "PATCH") {
      patches.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    }
    throw new Error(`unexpected fetch ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return { patches };
}

describe("ProfileBorderPicker", () => {
  it("shows supporter borders, locks Supporter+ borders, and saves the picked border", async () => {
    const { patches } = mockUser({
      patreonTier: "supporter",
      patreonExpiresAt: null,
      isPatronActive: true,
      isAdmin: false,
      patreonProfileBorder: "soft-glow",
      patreonHighlightColor: "#d4a24c",
    });

    render(<ProfileBorderPicker previewName="Alex" />);

    const defaultTint = await screen.findByRole("button", { name: /Default Tint/ });
    expect(defaultTint.hasAttribute("disabled")).toBe(false);

    const comet = screen.getByRole("button", { name: /Comet Ring/ });
    expect(comet.hasAttribute("disabled")).toBe(true);

    fireEvent.click(defaultTint);
    await waitFor(() => expect(patches).toEqual([{ patreonProfileBorder: "default-tint" }]));

    // Clicking the border that is already equipped removes it.
    expect(defaultTint.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(defaultTint);
    await waitFor(() =>
      expect(patches).toEqual([
        { patreonProfileBorder: "default-tint" },
        { patreonProfileBorder: null },
      ])
    );
  });

  it("locks paid borders for a signed-in non-supporter", async () => {
    mockUser({
      patreonTier: null,
      patreonExpiresAt: null,
      isPatronActive: false,
      isAdmin: false,
      patreonProfileBorder: null,
      patreonHighlightColor: null,
    });

    render(<ProfileBorderPicker />);

    const softGlow = await screen.findByRole("button", { name: /Soft Glow/ });
    expect(softGlow.hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: /Default Tint/ }).hasAttribute("disabled")).toBe(
      true
    );
    expect(screen.queryByText(/Winter Holiday/)).toBeNull();
  });
});
