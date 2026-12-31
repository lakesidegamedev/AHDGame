import type { Metadata } from "next";
import { AndyPage } from "./AndyPage";

export const metadata: Metadata = { title: "Andy", robots: { index: false } };

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ c?: string | string[] }>;
}) {
  const { c } = await searchParams;
  return <AndyPage convId={typeof c === "string" && c.length <= 80 ? c : null} />;
}
