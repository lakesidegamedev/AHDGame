/**
 * Real organization emblems for seeded political groups / PACs.
 * Keyed by sourceKey (stable across renames) and canonical name.
 */
export const ESTABLISHED_GROUP_LOGOS_BY_SOURCE_KEY: Record<string, string> = {
  "established:us:liberty-firearms-association":
    "https://upload.wikimedia.org/wikipedia/commons/c/c7/National_Rifle_Association_official_logo.svg",
  "established:us:national-business-council":
    "https://upload.wikimedia.org/wikipedia/commons/c/c2/United_States_Chamber_of_Commerce_logo.svg",
  "established:us:environmental-action-league":
    "https://upload.wikimedia.org/wikipedia/en/c/c6/Sierra_Club_logo.png",
  "established:us:american-labor-federation":
    "https://upload.wikimedia.org/wikipedia/en/c/cf/AFL-CIO-seal.svg",
  "established:us:farmers-alliance":
    "https://upload.wikimedia.org/wikipedia/commons/b/b7/American_Farm_Bureau_Federation_logo.svg",
};

export const ESTABLISHED_GROUP_LOGOS_BY_NAME: Record<string, string> = {
  "National Rifle Association":
    "https://upload.wikimedia.org/wikipedia/commons/c/c7/National_Rifle_Association_official_logo.svg",
  "U.S. Chamber of Commerce":
    "https://upload.wikimedia.org/wikipedia/commons/c/c2/United_States_Chamber_of_Commerce_logo.svg",
  "Sierra Club": "https://upload.wikimedia.org/wikipedia/en/c/c6/Sierra_Club_logo.png",
  "AFL-CIO": "https://upload.wikimedia.org/wikipedia/en/c/cf/AFL-CIO-seal.svg",
  "American Farm Bureau Federation":
    "https://upload.wikimedia.org/wikipedia/commons/b/b7/American_Farm_Bureau_Federation_logo.svg",
};

export function establishedGroupLogoUrl(
  sourceKey?: string | null,
  name?: string | null
): string | null {
  if (sourceKey) {
    const byKey = ESTABLISHED_GROUP_LOGOS_BY_SOURCE_KEY[sourceKey.trim()];
    if (byKey) return byKey;
  }
  if (name) {
    const byName = ESTABLISHED_GROUP_LOGOS_BY_NAME[name.trim()];
    if (byName) return byName;
  }
  return null;
}
