/** @vitest-environment happy-dom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NextIntlClientProvider } from "next-intl";
import messages from "../../../../../messages/en/elections.json";
import { CanvassingPanel } from "./CanvassingPanel";
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("keeps a selected category when the census preview arrives", async () => {
  let finishPreview!: (response: unknown) => void;
  const pending = new Promise((resolve) => {
    finishPreview = resolve;
  });
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) =>
      url.endsWith("/eligibility")
        ? Promise.resolve({
            ok: true,
            json: async () => ({ ok: true, stateId: "GA", source: "home" }),
          })
        : pending
    )
  );
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <CanvassingPanel countryId="US" />
    </NextIntlClientProvider>
  );
  await screen.findByRole("combobox");
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: /Canvass Voters.*Loading price/i })
      .disabled
  ).toBe(true);
  finishPreview({
    ok: true,
    json: async () => ({
      stateId: "GA",
      fundsCost: 134,
      currency: "USD",
      targets: [
        { dimension: "race", bucket: "white" },
        { dimension: "education", bucket: "college" },
      ],
      preview: null,
    }),
  });
  await screen.findByRole("option", { name: "Education" });
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: /Canvass Voters.*\$134\.00/i }).disabled
  ).toBe(true);
  const category = screen.getByRole("combobox") as HTMLSelectElement;
  fireEvent.change(category, { target: { value: "education" } });
  expect(category.value).toBe("education");
  expect([...category.options].map((option) => option.value)).not.toContain("ideology");
});

describe("country target vocabulary", () => {
  it.each(["UK", "JP", "DE", "IE", "CN", "BR", "DD"])(
    "offers only %s census buckets",
    async (countryId) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) => ({
          ok: true,
          json: async () =>
            url.endsWith("/eligibility")
              ? { ok: true, stateId: "region", source: "home" }
              : {
                  stateId: "region",
                  targets: [{ dimension: "education", bucket: "tertiary" }],
                  preview: null,
                },
        }))
      );
      render(
        <NextIntlClientProvider locale="en" messages={messages}>
          <CanvassingPanel countryId={countryId} />
        </NextIntlClientProvider>
      );
      const categories = (await screen.findAllByRole("combobox"))[0] as HTMLSelectElement;
      await waitFor(() =>
        expect([...categories.options].map((option) => option.value).filter(Boolean)).toEqual([
          "education",
        ])
      );
    }
  );
});

it("names the state and leads the preview with the turnout change", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) =>
      Promise.resolve({
        ok: true,
        json: async () =>
          url.endsWith("/eligibility")
            ? { ok: true, stateId: "OH", source: "home" }
            : {
                stateId: "OH",
                fundsCost: 134,
                currency: "USD",
                targets: [{ dimension: "race", bucket: "white" }],
                preview: { bucketBoost: 0.519, turnoutBefore: 54.61, turnoutAfter: 54.79 },
              },
      })
    )
  );
  const { container } = render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <CanvassingPanel countryId="US" />
    </NextIntlClientProvider>
  );
  await screen.findByRole("combobox");
  const text = container.textContent ?? "";
  expect(text).toContain("Canvassing in Ohio.");
  await waitFor(() =>
    expect(container.textContent).toContain(
      "Expected effect: target turnout 54.61% to 54.79% (+0.18 points). Group boost applied: +0.52."
    )
  );
});

it.each(["default", "blend"] as const)(
  "keeps %s purchases locked while a selected audience is repriced",
  async (variant) => {
    const data = {
      stateId: "GA",
      fundsCost: 134,
      currency: "USD",
      targets: [{ dimension: "race", bucket: "white" }],
      preview: null,
    };
    let resolve!: (value: Response) => void;
    const pending = new Promise<Response>((done) => {
      resolve = done;
    });
    const fetchMock = vi.fn((url: string) => {
      if (url.endsWith("/eligibility"))
        return Promise.resolve(Response.json({ ok: true, stateId: "GA", source: "home" }));
      if (url.includes("group=white")) return pending;
      return Promise.resolve(Response.json(data));
    });
    vi.stubGlobal("fetch", fetchMock);
    render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <CanvassingPanel countryId="US" variant={variant} />
      </NextIntlClientProvider>
    );
    await screen.findByRole("option", {
      name: "Select category" + (variant === "blend" ? "…" : "..."),
    });
    await waitFor(() => expect(screen.getAllByRole("option").length).toBeGreaterThan(1));
    fireEvent.change(screen.getAllByRole("combobox")[0], { target: { value: "race" } });
    fireEvent.change(screen.getAllByRole("combobox")[1], { target: { value: "white" } });
    const submit = () =>
      screen
        .getAllByRole<HTMLButtonElement>("button")
        .find((b) => b.textContent?.toLowerCase().startsWith("canvass voters"))!;
    expect(submit().disabled).toBe(true);
    expect(screen.queryByRole("region", { name: "Review your action" })).toBeNull();
    resolve(Response.json({ ...data, fundsCost: 155 }));
    const review = await screen.findByRole("region", { name: "Review your action" });
    expect(review.textContent).toContain("Georgia");
    expect(review.textContent).toContain("$155.00");
    expect(submit().disabled).toBe(false);
  }
);
