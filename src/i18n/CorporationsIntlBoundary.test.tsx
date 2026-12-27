import { isValidElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AUTH_COOKIE_NAME } from "@/lib/authCookieName";
import { RouteIntlProvider } from "@/i18n/RouteIntlProvider";

const mockHasCookie = vi.fn<(name: string) => boolean>();
const mockGetMessages = vi.fn<() => Promise<Record<string, unknown>>>();

vi.mock("next/headers", () => ({
  cookies: async () => ({ has: mockHasCookie }),
}));

vi.mock("next-intl/server", () => ({
  getMessages: () => mockGetMessages(),
}));

import { CorporationsIntlBoundary } from "./CorporationsIntlBoundary";

describe("CorporationsIntlBoundary", () => {
  beforeEach(() => {
    mockHasCookie.mockReset();
    mockGetMessages.mockReset();
  });

  it("returns children directly for signed-out requests without reading messages", async () => {
    mockHasCookie.mockReturnValue(false);
    const child = <span>public</span>;
    const result = await CorporationsIntlBoundary({ children: child });
    expect(mockHasCookie).toHaveBeenCalledWith(AUTH_COOKIE_NAME);
    expect(mockGetMessages).not.toHaveBeenCalled();
    expect(isValidElement(result)).toBe(true);
    expect(result.props.children).toBe(child);
  });

  it("wraps signed-in requests in RouteIntlProvider with only corporations messages", async () => {
    const corporations = { title: "Corporations" };
    const nav = { home: "Home" };
    mockHasCookie.mockReturnValue(true);
    mockGetMessages.mockResolvedValue({ corporations, nav });
    const child = <span>signed-in</span>;

    const result = await CorporationsIntlBoundary({ children: child });
    expect(mockHasCookie).toHaveBeenCalledWith(AUTH_COOKIE_NAME);
    expect(mockGetMessages).toHaveBeenCalledTimes(1);
    expect(isValidElement(result)).toBe(true);
    expect(result.type).toBe(RouteIntlProvider);
    expect(result.props.messages).toEqual({ corporations });
    expect(result.props.messages.corporations).toBe(corporations);
    expect(result.props.children).toBe(child);
  });
});
