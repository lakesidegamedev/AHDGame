import { canTableResolutionType, type OrganizationCategory } from "@/lib/constants/orgCategory";

/**
 * An arms embargo is a sanctions resolution on weapons alone. Any org that can
 * sanction can pass one, and so can a diplomatic forum or a defence pact, which
 * have no wider trade powers.
 */
export function canTableArmsEmbargo(category: OrganizationCategory): boolean {
  return (
    canTableResolutionType(category, "sanctions") ||
    category === "political" ||
    category === "security"
  );
}
