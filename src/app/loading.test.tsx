/** @vitest-environment happy-dom */
import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import RootLoading from "./loading";

it("announces loading inside the existing shell and only spans columns on large screens", () => {
  const { container } = render(
    <>
      <nav aria-label="Game navigation" />
      <main>
        <RootLoading />
      </main>
    </>
  );
  expect(screen.getByRole("status").textContent?.trim()).toBe("Loading page…");
  expect(screen.getAllByRole("navigation")).toHaveLength(1);
  expect(screen.getAllByRole("main")).toHaveLength(1);
  const hero = container.querySelector('[class~="lg:grid-cols-5"]');
  expect(Array.from(hero?.children ?? []).map((column) => Array.from(column.classList))).toEqual([
    expect.arrayContaining(["lg:col-span-3"]),
    expect.arrayContaining(["lg:col-span-2"]),
  ]);
  expect(hero?.querySelector('[class*=" col-span-"], [class^="col-span-"]')).toBeNull();
});
