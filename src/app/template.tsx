import { cookies, headers } from "next/headers";
import { getMessages } from "next-intl/server";
import type { ReactNode } from "react";
import {
  nonShellClientMessages,
  pickClientNamespaces,
  signedOutTemplateNamespaces,
} from "@/i18n/clientCatalog";
import { AUTH_COOKIE_NAME } from "@/lib/authCookieName";
import { RouteIntlProvider } from "@/i18n/RouteIntlProvider";
import { ExperimentalPageReveal } from "@/components/ExperimentalPageReveal";
import { isExperimentalUiEnabled } from "@/lib/api/experimentalUi";

/**
 * Per-navigation message provider for signed-out visitors.
 *
 * Signed-in players receive the full catalog once from `RootLayout`, so this
 * template skips serializing messages on every navigation for them. Signed-out
 * visitors only receive the shell subset from `RootLayout`, so public routes
 * merge in their remaining namespaces here.
 */
export default async function RootTemplate({ children }: { children: ReactNode }) {
  // The opt-in is resolved on the server from the cookie ("1" or "0") first,
  // falling back to the account record only when the cookie is absent.
  const [cookieStore, experimentalUi] = await Promise.all([cookies(), isExperimentalUiEnabled()]);
  const signedOut = !cookieStore.has(AUTH_COOKIE_NAME);

  if (!signedOut) {
    return <ExperimentalPageReveal enabled={experimentalUi}>{children}</ExperimentalPageReveal>;
  }

  const [messages, requestHeaders] = await Promise.all([getMessages(), headers()]);
  const trimmed = signedOutTemplateNamespaces(requestHeaders.get("x-pathname") ?? "/");
  const routeMessages = trimmed
    ? pickClientNamespaces(messages, trimmed)
    : nonShellClientMessages(messages);
  return (
    <RouteIntlProvider messages={routeMessages}>
      <ExperimentalPageReveal enabled={experimentalUi}>{children}</ExperimentalPageReveal>
    </RouteIntlProvider>
  );
}
