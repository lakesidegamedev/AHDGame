/** How each question is asked after the one before it went clearly well or badly. */
import type { QuestionOpenings } from "@/lib/nationalQuestion/rules/chapters";

export const UNITED_KINGDOM_OPENINGS = {
  uk_growth_or_a_sound_pound: {
    chapterId: "uk_commonwealth_or_continent",
    left: {
      good: {
        title: "Old Friends, New Factories",
        prompt:
          "Commonwealth trade served people well. Should Britain now plan for faster growth, or keep the pound steady?",
        opening: -15,
        leaves: {
          id: "uk_trusted_trade_routes",
          name: "Trusted Trade Routes",
          description: "Families know the goods and the people who send them.",
          effects: { approval: 1 },
        },
      },
      bad: {
        title: "Old Markets, Slow Orders",
        prompt:
          "Looking to the Commonwealth let people down. Should Britain plan its way to growth, or make the pound steady first?",
        opening: -20,
        leaves: {
          id: "uk_lost_orders",
          name: "Lost Orders",
          description: "Buyers across the Channel went elsewhere.",
          effects: { investorConfidence: -1 },
        },
      },
    },
    right: {
      good: {
        title: "Room to Grow",
        prompt:
          "Closer ties with the continent worked. Should Britain use them to grow faster, or to keep the pound steady?",
        opening: -10,
        leaves: {
          id: "uk_orders_from_next_door",
          name: "Orders from Next Door",
          description: "Factories sell more to the neighbors.",
          effects: { investorConfidence: 1 },
        },
      },
      bad: {
        title: "A Cold Welcome",
        prompt:
          "Looking to the continent left people unsure. Should Britain plan its own growth, or steady the pound and wait?",
        opening: 15,
        leaves: {
          id: "uk_old_friends_missed",
          name: "Old Friends Missed",
          description: "Many feel the Commonwealth was let go.",
          effects: { approval: -1 },
        },
      },
    },
  },
  uk_public_or_private: {
    chapterId: "uk_growth_or_a_sound_pound",
    left: {
      good: {
        title: "The Plan That Worked",
        prompt:
          "Planning won people over. Should the state now own more of industry, or have private owners earned their turn?",
        opening: -15,
        leaves: {
          id: "uk_faith_in_planning",
          name: "Faith in Planning",
          description: "People believe government can get things built.",
          effects: { approval: 1 },
        },
      },
      bad: {
        title: "The Plan That Slipped",
        prompt:
          "Planning promised more than people felt. Should the state still run the great industries, or let private owners try?",
        opening: 25,
        leaves: {
          id: "uk_missed_targets",
          name: "Missed Targets",
          description: "Firms no longer believe official forecasts.",
          effects: { investorConfidence: -1 },
        },
      },
    },
    right: {
      good: {
        title: "Sound Money, Whose Industry?",
        prompt:
          "A steady pound earned trust. Should private owners now run the great industries, or should they stay public?",
        opening: 15,
        leaves: {
          id: "uk_a_pound_you_can_trust",
          name: "A Pound You Can Trust",
          description: "Traders abroad are happy to be paid in pounds.",
          effects: { investorConfidence: 1 },
        },
      },
      bad: {
        title: "Paid For by the North",
        prompt:
          "Defending the pound cost people dearly. Should the state protect the old industries, or sell them?",
        opening: -20,
        leaves: {
          id: "uk_quiet_shipyards",
          name: "Quiet Shipyards",
          description: "Industrial towns say they paid for the pound.",
          effects: { approval: -1 },
        },
      },
    },
  },
  uk_four_nations_one_state: {
    chapterId: "uk_public_or_private",
    left: {
      good: {
        title: "Shared by Four Nations",
        prompt:
          "Public ownership kept people's trust. Should each nation now run its own services, or should London run them for all?",
        opening: 15,
        leaves: {
          id: "uk_pride_in_public_service",
          name: "Pride in Public Service",
          description: "People feel the railways and mines are theirs.",
          effects: { approval: 1 },
        },
      },
      bad: {
        title: "London Ran It Badly",
        prompt:
          "Public ownership let people down. Should each nation try to do better itself, or should London put it right?",
        opening: -20,
        leaves: {
          id: "uk_old_machines",
          name: "Old Machines",
          description: "Public industries fell behind their rivals.",
          effects: { investorConfidence: -1 },
        },
      },
    },
    right: {
      good: {
        title: "Owners and Neighbors",
        prompt:
          "Private ownership went well. Should each nation shape its own path from here, or should London keep one course?",
        opening: 10,
        leaves: {
          id: "uk_a_share_in_it",
          name: "A Share in It",
          description: "New owners look after what they bought.",
          effects: { investorConfidence: 1 },
        },
      },
      bad: {
        title: "Sold Without Asking",
        prompt:
          "Many never forgave the sales. Should each nation decide such things itself, or should London still decide for all?",
        opening: -25,
        leaves: {
          id: "uk_nobody_asked_us",
          name: "Nobody Asked Us",
          description: "Whole towns say the choice was made elsewhere.",
          effects: { approval: -1 },
        },
      },
    },
  },
  uk_terms_with_europe: {
    chapterId: "uk_four_nations_one_state",
    left: {
      good: {
        title: "Sharing Comes Easily",
        prompt:
          "Handing down power worked at home. Should Britain share rules with its neighbors too, or keep its distance?",
        opening: -15,
        leaves: {
          id: "uk_closer_to_home",
          name: "Closer to Home",
          description: "People know who runs their schools.",
          effects: { approval: 1 },
        },
      },
      bad: {
        title: "Too Many Capitals",
        prompt:
          "Handing down power left people confused. Should Britain still tie itself to its neighbors, or keep decisions at home?",
        opening: 20,
        leaves: {
          id: "uk_four_sets_of_forms",
          name: "Four Sets of Forms",
          description: "Firms fill in the same form four ways.",
          effects: { investorConfidence: -1 },
        },
      },
    },
    right: {
      good: {
        title: "One Voice in Europe",
        prompt:
          "Holding the center kept Britain steady. Should it use that voice up close with its neighbors, or from a distance?",
        opening: 10,
        leaves: {
          id: "uk_clear_lines",
          name: "Clear Lines",
          description: "Firms deal with one government and one answer.",
          effects: { investorConfidence: 1 },
        },
      },
      bad: {
        title: "Far from London",
        prompt:
          "Deciding everything in London cost trust. Should Britain look for friends next door, or show it can stand alone?",
        opening: 15,
        leaves: {
          id: "uk_unheard_nations",
          name: "Unheard Nations",
          description: "Three nations feel spoken for.",
          effects: { approval: -1 },
        },
      },
    },
  },
  uk_build_or_save: {
    chapterId: "uk_terms_with_europe",
    left: {
      good: {
        title: "Friends Who Buy",
        prompt:
          "Close ties served people well. Should Britain borrow to build in every region, or keep borrowing low?",
        opening: -10,
        leaves: {
          id: "uk_easy_crossings",
          name: "Easy Crossings",
          description: "People travel, study and work next door.",
          effects: { approval: 1 },
        },
      },
      bad: {
        title: "Close, but at What Price?",
        prompt:
          "Close ties left many people sour. Should Britain build at home to win them back, or keep borrowing low?",
        opening: -20,
        leaves: {
          id: "uk_rules_from_elsewhere",
          name: "Rules from Elsewhere",
          description: "Many feel the rules are written by others.",
          effects: { approval: -1 },
        },
      },
    },
    right: {
      good: {
        title: "Going It Alone, and Well",
        prompt:
          "Keeping its distance suited Britain. Should it borrow to build on that, or keep borrowing low?",
        opening: 10,
        leaves: {
          id: "uk_its_own_pace",
          name: "Its Own Pace",
          description: "Britain signs the deals that suit it.",
          effects: { approval: 1 },
        },
      },
      bad: {
        title: "Papers at the Port",
        prompt:
          "Keeping a distance cost more than people hoped. Should Britain borrow and rebuild, or save its way back?",
        opening: -15,
        leaves: {
          id: "uk_slow_ports",
          name: "Slow Ports",
          description: "Lorries wait while papers are checked.",
          effects: { investorConfidence: -1 },
        },
      },
    },
  },
} satisfies Record<string, QuestionOpenings>;
