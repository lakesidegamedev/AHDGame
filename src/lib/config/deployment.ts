type DeploymentEnv = Record<string, string | undefined>;

export function deploymentEnvironment(env: DeploymentEnv): string | undefined {
  return env.AHD_DEPLOYMENT_ENVIRONMENT;
}

export function configuredBuildCommit(env: DeploymentEnv): string | undefined {
  return env.BUILD_GIT_COMMIT_SHA;
}

/** Legacy and current deployment names use the same ASCII slug format. */
export function deploymentTagSlug(tag: string): string {
  let slug = "";
  let needsSeparator = false;
  for (const character of tag.toLowerCase()) {
    if ((character >= "a" && character <= "z") || (character >= "0" && character <= "9")) {
      if (needsSeparator && slug) slug += "-";
      slug += character;
      needsSeparator = false;
    } else {
      needsSeparator = true;
    }
  }
  return slug || "local";
}
