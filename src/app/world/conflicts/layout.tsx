import type { ReactNode } from "react";
import { IBM_Plex_Mono } from "next/font/google";
import "./_coldwar/theme.css";
import { ColdWarDialHydrator } from "./_coldwar/ColdWarDialHydrator";

const coldWarMono = IBM_Plex_Mono({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  display: "swap",
  variable: "--font-cold-war-mono",
});

export default function ConflictsLayout({ children }: { children: ReactNode }) {
  return (
    <div className={`cw-root ${coldWarMono.variable}`}>
      <ColdWarDialHydrator />
      {children}
    </div>
  );
}
