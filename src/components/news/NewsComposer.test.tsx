/** @vitest-environment happy-dom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { NewsComposer } from "./NewsComposer";

vi.mock("@/contexts/CurrencyContext", () => ({ useCurrency: () => ({ currencyCode: "USD" }) }));
vi.mock("@/components/Avatar", () => ({ Avatar: () => null }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const company = { id: "111111111111111111111111", name: "Northern Gazette" };
const writer = { id: "222222222222222222222222", name: "Alex Finch" };

it("defaults to personal publication and sends only the selected company's ID", async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ companies: [{ ...company, writers: null }] }))
    .mockResolvedValueOnce(Response.json({ post: { publisher: company } }));
  vi.stubGlobal("fetch", request);
  const onPost = vi.fn();
  render(<NewsComposer authorName="Iris" feedType="article" onPost={onPost} />);
  const select = await screen.findByRole<HTMLSelectElement>("combobox");
  expect(select.value).toBe("");
  fireEvent.change(select, { target: { value: company.id } });
  expect(screen.queryByText("Manage writers (0)")).toBeNull();
  fireEvent.change(screen.getByRole("textbox", { name: "Post content" }), {
    target: { value: "Hello" },
  });
  fireEvent.submit(select.closest("form")!);
  await waitFor(() => expect(onPost).toHaveBeenCalledWith({ publisher: company }));
  expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({
    content: "Hello",
    feedType: "article",
    publisherId: company.id,
  });
});

it("allows a CEO to appoint and remove a writer without publishing the draft", async () => {
  const list = (writers: (typeof writer)[]) =>
    Response.json({ companies: [{ ...company, writers }] });
  const request = vi
    .fn()
    .mockResolvedValueOnce(list([]))
    .mockResolvedValueOnce(Response.json({ results: [writer] }))
    .mockResolvedValueOnce(list([writer]))
    .mockResolvedValueOnce(list([]));
  vi.stubGlobal("fetch", request);
  const onPost = vi.fn();
  render(<NewsComposer authorName="Iris" feedType="article" onPost={onPost} />);
  fireEvent.change(await screen.findByRole("combobox"), { target: { value: company.id } });
  fireEvent.click(screen.getByText("Manage writers (0)"));
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Alex" } });
  fireEvent.click(await screen.findByText("Appoint", {}, { timeout: 5000 }));
  fireEvent.click(await screen.findByText("Remove"));
  await screen.findByText("Manage writers (0)");
  expect(request.mock.calls.slice(2).map((call) => JSON.parse(call[1].body))).toEqual(
    ["appoint", "remove"].map((action) => ({
      action,
      publisherId: company.id,
      characterId: writer.id,
    }))
  );
  expect(onPost).not.toHaveBeenCalled();
});

it("keeps sponsored placements separate", () => {
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  render(<NewsComposer authorName="Iris" feedType="advertisement" onPost={vi.fn()} />);
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(request).not.toHaveBeenCalled();
});
