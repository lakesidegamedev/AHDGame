/**
 * @vitest-environment happy-dom
 */
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NavbarTopFlair } from "./NavbarTopFlair";

const route = vi.hoisted(() => ({ pathname: "/profile", search: "" }));

vi.mock("next/navigation", () => ({
  usePathname: () => route.pathname,
  useSearchParams: () => new URLSearchParams(route.search),
}));

describe("NavbarTopFlair", () => {
  it("shows the Loading word while the client boots", () => {
    const { container } = render(<NavbarTopFlair bootLoading />);
    expect(screen.getByText("Loading")).toBeTruthy();
    expect(container.querySelector(".ahd-nav-flair-track")).not.toBeNull();
  });

  it("omits the Loading word in native shells that draw their own load chrome", () => {
    const { container } = render(<NavbarTopFlair bootLoading showLabel={false} />);
    expect(screen.queryByText("Loading")).toBeNull();
    expect(container.querySelector(".ahd-nav-flair-track")).not.toBeNull();
  });

  it("keeps the bar without the Loading word for an in-app page change", async () => {
    route.pathname = "/profile";
    route.search = "";
    const { container, rerender } = render(<NavbarTopFlair bootLoading={false} />);
    const anchor = document.createElement("a");
    anchor.href = "/market?tab=stocks";
    document.body.appendChild(anchor);

    fireEvent.pointerDown(anchor);
    expect(screen.queryByText("Loading")).toBeNull();
    expect(container.querySelector(".ahd-nav-flair-track")).not.toBeNull();

    route.pathname = "/market";
    route.search = "?tab=stocks";
    rerender(<NavbarTopFlair bootLoading={false} />);
    await waitFor(() => expect(container.querySelector(".ahd-nav-flair-track")).toBeNull());
    anchor.remove();
  });

  it("clears the bar after a query-only navigation", async () => {
    route.pathname = "/market";
    route.search = "?tab=stocks";
    const { container, rerender } = render(<NavbarTopFlair bootLoading={false} />);
    const anchor = document.createElement("a");
    anchor.href = "/market?tab=bonds";
    document.body.appendChild(anchor);

    fireEvent.pointerDown(anchor);
    route.search = "?tab=bonds";
    rerender(<NavbarTopFlair bootLoading={false} />);
    await waitFor(() => expect(container.querySelector(".ahd-nav-flair-track")).toBeNull());
    anchor.remove();
  });
});
