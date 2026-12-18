import { US_ESTABLISHED_GROUPS } from "@/lib/countries/us/data/politicalGroupTemplates";

export interface EstablishedGroupTemplate {
  slug: string;
  name: string;
  policyArea: string;
  description: string;
  alignedSectorTypes: string[];
  logoUrl?: string;
}

const TEMPLATES: Readonly<Partial<Record<string, readonly EstablishedGroupTemplate[]>>> = {
  US: US_ESTABLISHED_GROUPS,
};

export function establishedGroupTemplates(countryId: string): readonly EstablishedGroupTemplate[] {
  return TEMPLATES[countryId.toUpperCase()] ?? [];
}
