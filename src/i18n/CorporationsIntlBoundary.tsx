import { cookies } from "next/headers";
import { getMessages } from "next-intl/server";
import type { ReactNode } from "react";
import { DEFERRED_CORP_CLIENT_NAMESPACES, pickClientNamespaces } from "@/i18n/clientCatalog";
import { RouteIntlProvider } from "@/i18n/RouteIntlProvider";
import { AUTH_COOKIE_NAME } from "@/lib/authCookieName";

/**
 * Provides deferred corporation client messages for signed-in visitors on routes
 * that translate `corporations.*`. Signed-out visitors already get their route
 * namespaces from `RootTemplate`, so this skips double serialization for them.
 */
export async function CorporationsIntlBoundary({ children }: { children: ReactNode }) {
  const cookieStore = await cookies();
  if (!cookieStore.has(AUTH_COOKIE_NAME)) {
    return <>{children}</>;
  }

  const messages = await getMessages();
  const corpMessages = pickClientNamespaces(messages, DEFERRED_CORP_CLIENT_NAMESPACES);
  return <RouteIntlProvider messages={corpMessages}>{children}</RouteIntlProvider>;
}
