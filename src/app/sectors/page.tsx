import type { Metadata } from "next";
import { publicPageMetadata } from "@/lib/siteMetadata";
import SectorsClient from "./SectorsClient";

export function generateMetadata(): Metadata {
  return publicPageMetadata({
    title: "Sectors | A House Divided",
    description: "Browse operating sectors and sectors for sale by industry and country.",
    pathname: "/sectors",
  });
}

export default function SectorsPage() {
  return <SectorsClient />;
}
