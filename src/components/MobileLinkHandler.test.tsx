/** @vitest-environment happy-dom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MessageLinks } from "@/app/notifications/inbox/MessageLinks";
import { routeMobileLink } from "./MobileLinkHandler";

afterEach(cleanup);

function tap(href: string, options: MouseEventInit = {}, download = false) {
  const a = document.createElement("a");
  a.href = href;
  a.target = "_blank";
  a.rel = "noreferrer";
  if (download) a.download = "report";
  const icon = document.createElement("span");
  a.append(icon);
  const notify = vi.fn();
  const event = new MouseEvent("click", { bubbles: true, cancelable: true, ...options });
  vi.spyOn(event, "composedPath").mockReturnValue([icon, a, document]);
  routeMobileLink(event, notify);
  const result = event.defaultPrevented ? "blocked" : a.target;
  return { result, notify };
}

it("routes a new tab in the current view and provides an external link fallback", () => {
  const { result, notify } = tap("https://discord.gg/example");
  expect(result).toBe("_self");
  expect(notify).toHaveBeenCalledWith(
    expect.objectContaining({ href: "https://discord.gg/example" })
  );
  expect(tap("/congress/bills/42?tab=1#vote").result).toBe("_self");
});
it("preserves downloads and deliberate modifier clicks and refuses unsafe links", () => {
  expect(tap("/a", {}, true).result).toBe("_blank");
  expect(tap("/a", { metaKey: true }).result).toBe("_blank");
  expect(tap("javascript:void(0)").result).toBe("blocked");
  expect(tap("https://user@example.com").result).toBe("blocked");
});
it("links just real game pages in mail and preserves the message", () => {
  const text =
    "Vote (https://www.ahousedividedgame.com/congress/bills/42?a=1#vote).\nhttps://ahousedividedgame.com.evil.example/profile https://ahousedividedgame.com/api/a";
  const { container } = render(<MessageLinks text={text} />);
  expect(container.textContent).toBe(text);
  expect(screen.getByRole("link").getAttribute("href")).toBe("/congress/bills/42?a=1#vote");
});
