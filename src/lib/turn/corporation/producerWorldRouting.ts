import type { ProductionPlan } from "@/lib/market/producerMarket/production";
import type { RouteOffer } from "@/lib/market/producerMarket/routeRules";

export function buildWorldRouteOffers(
  producers: readonly { plan: ProductionPlan }[],
  backgroundOffers: readonly { id: string; commodity: string; countryId?: string }[],
  planCountry: ReadonlyMap<string, string>
): RouteOffer[] {
  const offers: RouteOffer[] = [];
  for (const producer of producers)
    for (const output of producer.plan.outputs)
      if (output.book === "world")
        offers.push({
          id: JSON.stringify([producer.plan.id, "output", output.commodity]),
          commodity: output.commodity,
          sellerCountry: planCountry.get(producer.plan.id) ?? "",
        });
  for (const offer of backgroundOffers)
    offers.push({
      id: offer.id,
      commodity: offer.commodity,
      sellerCountry: offer.countryId ?? "",
    });
  return offers;
}
