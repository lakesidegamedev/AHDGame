/** How each question is asked after the one before it went clearly well or badly. */
import type { QuestionOpenings } from "@/lib/nationalQuestion/rules/chapters";

export const ITALY_OPENINGS = {
  it_reform_or_order: {
    chapterId: "it_reform_or_tight_money",
    left: {
      good: {
        title: "Finish the Reforms",
        prompt:
          "Reform won people over. Should workers and students get more say too, or is it time to let production catch up?",
        opening: -20,
        leaves: {
          id: "it_faith_in_reform",
          name: "Faith in Reform",
          description: "People saw reform work and expect more of it.",
          effects: { approval: 1 },
        },
      },
      bad: {
        title: "Reform on Trial",
        prompt:
          "Reform let people down. Should Italy try again with workers and students, or turn to order and production?",
        opening: 15,
        leaves: {
          id: "it_broken_promises",
          name: "Broken Promises",
          description: "Many remember what reform was meant to bring.",
          effects: { approval: -1 },
        },
      },
    },
    right: {
      good: {
        title: "The Price of Calm",
        prompt:
          "Order and steady money paid off. Should workers and students now share the gains, or should nothing change?",
        opening: 15,
        leaves: {
          id: "it_a_steady_reputation",
          name: "A Steady Reputation",
          description: "Savers and firms trust the government's word.",
          effects: { investorConfidence: 1 },
        },
      },
      bad: {
        title: "After the Hard Line",
        prompt:
          "The hard line left people angry. Should workers and students get more say, or should order be pressed further?",
        opening: -20,
        leaves: {
          id: "it_old_grievances",
          name: "Old Grievances",
          description: "People remember who paid for tight money.",
          effects: { approval: -1 },
        },
      },
    },
  },
  it_pay_and_prices: {
    chapterId: "it_reform_or_order",
    left: {
      good: {
        title: "Keep What Was Won",
        prompt:
          "Workers gained ground and the country was glad of it. Should pay follow every price rise, or be held back now?",
        opening: -20,
        leaves: {
          id: "it_confident_workers",
          name: "Confident Workers",
          description: "Workers trust that a fair deal will hold.",
          effects: { approval: 1 },
        },
      },
      bad: {
        title: "The Cost of Reform",
        prompt:
          "New rights left many people sour. Should pay still follow prices, or be held back to keep them steady?",
        opening: 15,
        leaves: {
          id: "it_firms_on_edge",
          name: "Firms on Edge",
          description: "Employers fear the next demand.",
          effects: { investorConfidence: -1 },
        },
      },
    },
    right: {
      good: {
        title: "A Quiet Shop Floor",
        prompt:
          "Order kept the factories running and people accepted it. Should pay now catch up with prices, or stay held back?",
        opening: 15,
        leaves: {
          id: "it_reliable_factories",
          name: "Reliable Factories",
          description: "Orders leave on time, and buyers come back.",
          effects: { investorConfidence: 1 },
        },
      },
      bad: {
        title: "Pay Long Held Back",
        prompt:
          "Order left workers feeling cheated. Should pay now rise with prices, or be held back once more?",
        opening: -20,
        leaves: {
          id: "it_bitter_workers",
          name: "Bitter Workers",
          description: "Workers say they gave and got nothing back.",
          effects: { approval: -1 },
        },
      },
    },
  },
  it_rome_and_the_regions: {
    chapterId: "it_pay_and_prices",
    left: {
      good: {
        title: "Share It Evenly",
        prompt:
          "Protecting pay kept people content. Should Rome keep spreading money evenly, or should regions keep what they earn?",
        opening: -15,
        leaves: {
          id: "it_pay_that_kept_up",
          name: "Pay That Kept Up",
          description: "Families feel they did not fall behind.",
          effects: { approval: 1 },
        },
      },
      bad: {
        title: "Who Pays the Bill?",
        prompt:
          "Protecting pay left costs nobody wants to carry. Should Rome sort them out, or should each region pay its own way?",
        opening: 20,
        leaves: {
          id: "it_nervous_lenders",
          name: "Nervous Lenders",
          description: "Lenders wonder who will pay for past pay deals.",
          effects: { investorConfidence: -1 },
        },
      },
    },
    right: {
      good: {
        title: "Steady Money, Whose Hands?",
        prompt:
          "Steady prices earned trust. Should Rome keep hold of the money, or can the regions now be trusted with it?",
        opening: -15,
        leaves: {
          id: "it_plans_that_hold",
          name: "Plans That Hold",
          description: "Firms can plan a year ahead.",
          effects: { investorConfidence: 1 },
        },
      },
      bad: {
        title: "Rome Loses Its Grip",
        prompt:
          "Holding pay back cost Rome its good name. Should it keep control of public money, or hand it to the regions?",
        opening: 20,
        leaves: {
          id: "it_blame_for_rome",
          name: "Blame for Rome",
          description: "People blame the capital for thin pay packets.",
          effects: { approval: -1 },
        },
      },
    },
  },
  it_room_to_spend: {
    chapterId: "it_rome_and_the_regions",
    left: {
      good: {
        title: "What One Purse Can Do",
        prompt:
          "Sharing the money out from Rome worked. Should Italy borrow to do more, or save to keep the trust of lenders?",
        opening: -10,
        leaves: {
          id: "it_the_same_for_everyone",
          name: "The Same for Everyone",
          description: "Services feel fair from north to south.",
          effects: { approval: 1 },
        },
      },
      bad: {
        title: "A Tired Capital",
        prompt:
          "Rome kept the money and people feel badly served. Should it borrow and spend to win them back, or save first?",
        opening: -20,
        leaves: {
          id: "it_slow_offices",
          name: "Slow Offices",
          description: "A simple permit waits months in the capital.",
          effects: { investorConfidence: -1 },
        },
      },
    },
    right: {
      good: {
        title: "Regions on the Move",
        prompt:
          "The regions used their powers well. Should Italy borrow to build on that, or save while things go well?",
        opening: 15,
        leaves: {
          id: "it_local_pride",
          name: "Local Pride",
          description: "Regions compete to run the best services.",
          effects: { approval: 1 },
        },
      },
      bad: {
        title: "Twenty Sets of Rules",
        prompt:
          "The regions took charge and many felt let down. Should Italy borrow to repair the damage, or save to win back lenders?",
        opening: 20,
        leaves: {
          id: "it_uneven_country",
          name: "Uneven Country",
          description: "Where you live decides the care you get.",
          effects: { approval: -1 },
        },
      },
    },
  },
  it_who_will_do_the_work: {
    chapterId: "it_room_to_spend",
    left: {
      good: {
        title: "Hands for the Work",
        prompt:
          "Spending to grow went down well. Should Italy look abroad for the workers it needs, or put families at home first?",
        opening: -10,
        leaves: {
          id: "it_works_under_way",
          name: "Works Under Way",
          description: "New roads and schools are part of daily life.",
          effects: { approval: 1 },
        },
      },
      bad: {
        title: "Little to Show",
        prompt:
          "Big spending disappointed people. Should new workers from abroad help pay the way, or should families come first?",
        opening: 20,
        leaves: {
          id: "it_wary_lenders",
          name: "Wary Lenders",
          description: "Lenders ask hard questions before they lend.",
          effects: { investorConfidence: -1 },
        },
      },
    },
    right: {
      good: {
        title: "A Good Name to Use",
        prompt:
          "Saving earned trust. Should Italy use it to welcome workers from abroad, or to help families have more children?",
        opening: -15,
        leaves: {
          id: "it_a_good_name",
          name: "A Good Name",
          description: "Lenders and firms take the country at its word.",
          effects: { investorConfidence: 1 },
        },
      },
      bad: {
        title: "Cut Too Close",
        prompt:
          "Saving wore people down. Should Italy look abroad for workers, or help its own families first?",
        opening: 20,
        leaves: {
          id: "it_worn_out_services",
          name: "Worn-Out Services",
          description: "Nurseries and buses never got their money back.",
          effects: { approval: -1 },
        },
      },
    },
  },
} satisfies Record<string, QuestionOpenings>;
