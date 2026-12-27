import type { Metadata } from "next";
import Link from "next/link";
import { publicPageMetadata } from "@/lib/siteMetadata";
import { OPERATING_SECTOR_TYPES } from "@/lib/constants/corporations";
import {
  formatNationChoices,
  formatNationList,
  type MarketedWorld,
} from "@/lib/marketing/marketedWorld";
import { getMarketedWorldSafe } from "@/lib/marketing/marketedWorldServer";

export const metadata: Metadata = publicPageMetadata({
  title: "FAQ | A House Divided",
  description:
    "Frequently asked questions about A House Divided: gameplay, accounts, elections, corporations, investing, and technical support.",
  pathname: "/faq",
});

interface FAQItem {
  question: string;
  answer: string;
  link?: { href: string; label: string };
}

/**
 * Every answer that names a country takes it from `world`, never from a literal.
 *
 * This page shipped a hand-written country list for months after the playable
 * set changed, so new players were told to pick Germany or Japan at the exact
 * moment they were deciding whether to sign up.
 */
function buildFaqs(world: MarketedWorld): FAQItem[] {
  const playable = formatNationList(world.playable);
  const playableChoices = formatNationChoices(world.playable);
  const economy = formatNationList(world.economy);

  return [
    {
      question: "What is A House Divided?",
      answer: `A House Divided is a persistent multiplayer political and economic simulation. Players create characters, run for office, draft legislation, found corporations, trade stocks and forex, and shape the simulated ${playable}. One real hour equals one simulated political week.`,
    },
    {
      question: "Do I need to know real-world politics to play?",
      answer:
        "No. The game uses simplified mechanics inspired by real systems, but you learn as you go. The wiki and guides explain everything from filing candidacy to corporate bond issuance. Many successful players started with no political background.",
    },
    {
      question: "Is the game free?",
      answer:
        "Yes. A House Divided is free to play. Optional cosmetic purchases (profile borders, tints) support server costs. There are no pay-to-win mechanics. Every in-game advantage is earned through strategy and time investment.",
    },
    {
      question: "How do I create a character?",
      answer: `Register an account, then choose a name and country (${playableChoices}). Each country has its own legislature, election cycle, and economic rules. You can create multiple characters across different countries.`,
    },
    {
      question: "How do elections work?",
      answer:
        "Players declare candidacy during a nomination window, campaign to raise Political Influence (PI), and compete in a primary followed by a general election. The vote formula rewards PI, favorability, and campaign upgrades. See the Running for Office guide for the full breakdown.",
    },
    {
      question: "Can I run a business in the game?",
      answer: `Yes. You can found a corporation in any of ${OPERATING_SECTOR_TYPES.length} sectors, produce and trade commodities, issue shares and bonds, and compete for market share. Corporations operate independently of political careers, so you can be both a legislator and a CEO.`,
    },
    {
      question: "What is the hourly turn system?",
      answer:
        "The game advances every real hour. Each turn updates the simulation: elections progress, bills move through committees, commodity prices shift, forex rates adjust, and corporate financials update. You submit actions anytime, and they resolve on the next turn.",
    },
    {
      question: "How does the stock market work?",
      answer:
        "Publicly traded corporations issue shares with prices driven by supply, demand, dividends, and sector performance. Players buy and sell shares through the exchange. Bond markets and forex trading are also available for advanced players.",
    },
    {
      question: "What countries are available?",
      answer: `Currently ${playable}. Each has unique legislative structures, election timings, and economic starting conditions. Other nations such as ${economy} are simulated in the world economy and browsable, but are not yet open to play. More countries are planned for future releases.`,
    },
    {
      question: "How do I report a bug or suggest a feature?",
      answer:
        "Join our Discord server (linked in the footer) and use the #bugs or #suggestions channels. You can also email admin@ahousedividedgame.com. We review every report and prioritize based on impact and player votes.",
    },
    {
      question: "Is there a mobile app?",
      answer:
        "Yes. There’s an iPhone app in supported App Store regions and an Android test build. You can also play in a mobile browser.",
      link: {
        href: "https://lakesidegames.net/download/a-house-divided/",
        label: "See mobile downloads",
      },
    },
    {
      question: "What happens to my data if I stop playing?",
      answer:
        "Your account and characters remain indefinitely. Inactive characters may lose eligibility for certain active roles (e.g., elected office), but your assets, shares, and history are preserved. You can resume anytime.",
    },
  ];
}

export default async function FAQPage() {
  const world = await getMarketedWorldSafe();
  const FAQS = buildFaqs(world);
  const faqSchema = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: FAQS.map((faq) => ({
      "@type": "Question",
      name: faq.question,
      acceptedAnswer: {
        "@type": "Answer",
        text: faq.answer,
      },
    })),
  };

  return (
    <div className="min-h-screen bg-background pb-16">
      <div className="mx-auto max-w-3xl px-4 sm:px-6 py-10">
        <div className="mb-8">
          <nav
            className="mb-2 flex items-center gap-1.5 text-body-sm text-muted"
            aria-label="Breadcrumb"
          >
            <Link href="/" className="transition-colors hover:text-foreground">
              Home
            </Link>
            <span aria-hidden>/</span>
            <span className="font-medium text-foreground">FAQ</span>
          </nav>
          <h1 className="text-display font-bold tracking-tight">Frequently asked questions</h1>
          <p className="mt-2 text-body text-muted">
            Common questions about gameplay, accounts, and technical support.
          </p>
        </div>

        <div className="space-y-4">
          {FAQS.map((faq, i) => (
            <details
              key={i}
              className="group rounded-xl border border-card-border bg-card p-5 shadow-card open:bg-card-elevated/30"
            >
              <summary className="flex cursor-pointer items-center justify-between gap-4 text-body-lg font-semibold text-foreground list-none">
                <span>{faq.question}</span>
                <span className="shrink-0 text-muted transition-transform group-open:rotate-180">
                  <svg
                    className="h-4 w-4"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    strokeWidth={2}
                  >
                    <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                  </svg>
                </span>
              </summary>
              <p className="mt-3 text-body text-muted leading-relaxed">
                {faq.answer}
                {faq.link && (
                  <>
                    {" "}
                    <a href={faq.link.href} className="text-primary hover:underline">
                      {faq.link.label}
                    </a>
                  </>
                )}
              </p>
            </details>
          ))}
        </div>
      </div>

      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(faqSchema) }}
      />
    </div>
  );
}
