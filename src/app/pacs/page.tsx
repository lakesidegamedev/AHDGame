import PacsClient from "./PacsClient";
import { loadPacsPageData } from "@/lib/pacs/loadPacsPage";

export const dynamic = "force-dynamic";

export default async function PacsPage() {
  const initialData = await loadPacsPageData().catch(() => null);
  return <PacsClient initialData={initialData} />;
}
