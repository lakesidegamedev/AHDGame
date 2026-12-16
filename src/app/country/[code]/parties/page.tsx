import type { Metadata } from "next";
import { generateMetadata as generatePartiesMetadata } from "./layout";
import PartiesClient from "./PartiesClient";

export function generateMetadata(props: { params: Promise<{ code: string }> }): Promise<Metadata> {
  return generatePartiesMetadata(props);
}

export default function PartiesPage() {
  return <PartiesClient />;
}
