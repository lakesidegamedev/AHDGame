import type { Metadata } from "next";
import { publicPageMetadata } from "@/lib/siteMetadata";
import { FrontierRacesClient } from "./FrontierRacesClient";

export const dynamic = "force-dynamic";

export function generateMetadata(): Metadata {
  return publicPageMetadata({
    title: "Frontier programme races | A House Divided",
    description:
      "Nations and corporations race to finish frontier AI, fusion, orbital and biotech programmes. First to the threshold takes the method; the rest are licensed later.",
    pathname: "/frontier-races",
  });
}

export default function FrontierRacesPage() {
  return <FrontierRacesClient />;
}
