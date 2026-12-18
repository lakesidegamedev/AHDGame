import Link from "next/link";
import { useTranslations } from "next-intl";
import { CorporationLogo } from "@/components/corporation/CorporationLogo";
import { SectionHeader } from "./ProfileMeters";
import { PROFILE_LINK_CLASS } from "./profileStyles";

export interface CeoCorporationCardProps {
  corporationName: string;
  corporationRouteId: string;
  logoUrl?: string;
  isNationalEnterprise?: boolean;
}

export function CeoCorporationCard({
  corporationName,
  corporationRouteId,
  logoUrl,
  isNationalEnterprise,
}: CeoCorporationCardProps) {
  const t = useTranslations("profile.ceo");
  const href = `/corporation/${corporationRouteId}`;

  return (
    <section>
      <SectionHeader level="aside">{t("title")}</SectionHeader>
      <div className="flex gap-3">
        <Link href={href} className="shrink-0">
          <CorporationLogo logoUrl={logoUrl} name={corporationName} size="h-12 w-12" />
        </Link>
        <div className="min-w-0 flex-1">
          <Link
            href={href}
            className="block break-words text-body-sm font-medium leading-snug text-foreground hover:underline"
          >
            {corporationName}
          </Link>
          {isNationalEnterprise && (
            <p className="mt-0.5 text-body-sm text-muted">{t("nationalEnterprise")}</p>
          )}
          <Link href={href} className={`mt-1.5 inline-block text-body-sm ${PROFILE_LINK_CLASS}`}>
            {t("viewCorporation")}
          </Link>
        </div>
      </div>
    </section>
  );
}
