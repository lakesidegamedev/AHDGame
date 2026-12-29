/** How each question is asked after the one before it went clearly well or badly. */
import type { QuestionOpenings } from "@/lib/nationalQuestion/rules/chapters";

export const FRANCE_OPENINGS = {
  fr_rank_or_partnership: {
    chapterId: "fr_assembly_or_executive",
    left: {
      good: {
        title: "A Parliament Abroad",
        prompt:
          "Parliament governed and people were content. Should it steer France alone in the world, or bind it to its friends?",
        opening: 10,
        leaves: {
          id: "fr_trusted_deputies",
          name: "Trusted Deputies",
          description: "People feel their vote reaches the chamber.",
          effects: { approval: 1 },
        },
      },
      bad: {
        title: "Looking for Standing",
        prompt:
          "Parliament's rule left people tired of quarrels. Should France win back pride by standing alone, or lean on its friends?",
        opening: -20,
        leaves: {
          id: "fr_tired_of_quarrels",
          name: "Tired of Quarrels",
          description: "Voters expect deputies to argue and little to change.",
          effects: { approval: -1 },
        },
      },
    },
    right: {
      good: {
        title: "A Strong Voice",
        prompt:
          "A stronger leader served France well. Should that voice speak for France alone, or for France with its friends?",
        opening: -20,
        leaves: {
          id: "fr_a_steady_hand",
          name: "A Steady Hand",
          description: "Firms know who decides and for how long.",
          effects: { investorConfidence: 1 },
        },
      },
      bad: {
        title: "One Voice Too Many",
        prompt:
          "A stronger leader cost France some trust. Should it still go its own way abroad, or share decisions with friends?",
        opening: 15,
        leaves: {
          id: "fr_decrees_remembered",
          name: "Decrees Remembered",
          description: "People still resent orders from the top.",
          effects: { approval: -1 },
        },
      },
    },
  },
  fr_the_state_in_business: {
    chapterId: "fr_rank_or_partnership",
    left: {
      good: {
        title: "Made and Owned Here",
        prompt:
          "Standing alone made people proud. Should the state own the great companies too, or can private owners carry the flag?",
        opening: -20,
        leaves: {
          id: "fr_national_pride",
          name: "National Pride",
          description: "People feel France counts in the world.",
          effects: { approval: 1 },
        },
      },
      bad: {
        title: "The Cost of Going It Alone",
        prompt:
          "Standing alone cost more than it gave. Should the state still own the great companies, or let private owners in?",
        opening: 20,
        leaves: {
          id: "fr_few_friends_in_trade",
          name: "Few Friends in Trade",
          description: "Partners take their orders elsewhere.",
          effects: { investorConfidence: -1 },
        },
      },
    },
    right: {
      good: {
        title: "Open Doors, Whose Firms?",
        prompt:
          "Sharing the load worked. Should the great companies open to private owners too, or stay in public hands?",
        opening: 15,
        leaves: {
          id: "fr_partners_who_pay",
          name: "Partners Who Pay",
          description: "Shared projects bring steady orders.",
          effects: { investorConfidence: 1 },
        },
      },
      bad: {
        title: "What Is Still Ours?",
        prompt:
          "Leaning on partners left people uneasy. Should the state keep the great companies French, or sell them to shareholders?",
        opening: -20,
        leaves: {
          id: "fr_a_smaller_country",
          name: "A Smaller Country",
          description: "Some feel France gave too much away.",
          effects: { approval: -1 },
        },
      },
    },
  },
  fr_the_social_model: {
    chapterId: "fr_the_state_in_business",
    left: {
      good: {
        title: "Safe Jobs, Safe Pensions",
        prompt:
          "Public ownership kept people's trust. Should pensions and job rules stay as they are, or be loosened to cut costs?",
        opening: -20,
        leaves: {
          id: "fr_firms_that_belong_to_all",
          name: "Firms That Belong to All",
          description: "People take pride in public companies.",
          effects: { approval: 1 },
        },
      },
      bad: {
        title: "The Bill for the State",
        prompt:
          "Public ownership disappointed people. Should France still guard pensions and job rules, or loosen them to lower costs?",
        opening: 15,
        leaves: {
          id: "fr_tired_public_firms",
          name: "Tired Public Firms",
          description: "Buyers complain of late work and old machines.",
          effects: { investorConfidence: -1 },
        },
      },
    },
    right: {
      good: {
        title: "Share the Success",
        prompt:
          "Private ownership worked. Should the gains pay for strong protections, or is it time to loosen the rules too?",
        opening: 15,
        leaves: {
          id: "fr_champions_abroad",
          name: "Champions Abroad",
          description: "French firms win orders around the world.",
          effects: { investorConfidence: 1 },
        },
      },
      bad: {
        title: "Sold and Sorry",
        prompt:
          "Selling to private owners left people bitter. Should France hold tight to its protections, or keep loosening the rules?",
        opening: -25,
        leaves: {
          id: "fr_the_family_silver",
          name: "The Family Silver",
          description: "People say the best was sold too cheaply.",
          effects: { approval: -1 },
        },
      },
    },
  },
  fr_paris_and_the_rest: {
    chapterId: "fr_the_social_model",
    left: {
      good: {
        title: "Protection Everywhere",
        prompt:
          "Guarding the protections kept people's trust. Should money now go to small towns first, or to the biggest cities?",
        opening: -15,
        leaves: {
          id: "fr_a_net_that_holds",
          name: "A Net That Holds",
          description: "People feel safe enough to plan ahead.",
          effects: { approval: 1 },
        },
      },
      bad: {
        title: "Protected, but Where?",
        prompt:
          "Guarding the protections left many disappointed. Should money go to forgotten towns, or to cities that can create work?",
        opening: 15,
        leaves: {
          id: "fr_slow_to_hire",
          name: "Slow to Hire",
          description: "Firms think twice before each new contract.",
          effects: { investorConfidence: -1 },
        },
      },
    },
    right: {
      good: {
        title: "Where the Gains Go",
        prompt:
          "Rebuilding the model paid off. Should small towns now get their share, or should the big cities pull ahead?",
        opening: 10,
        leaves: {
          id: "fr_easier_hiring",
          name: "Easier Hiring",
          description: "Firms take on staff with less worry.",
          effects: { investorConfidence: 1 },
        },
      },
      bad: {
        title: "Towns Left Angry",
        prompt:
          "Rebuilding the model hurt trust far from Paris. Should money go there first, or to the biggest cities?",
        opening: -25,
        leaves: {
          id: "fr_crowded_roundabouts",
          name: "Crowded Roundabouts",
          description: "People still gather to say they were not heard.",
          effects: { approval: -1 },
        },
      },
    },
  },
  fr_today_or_tomorrow: {
    chapterId: "fr_paris_and_the_rest",
    left: {
      good: {
        title: "Every Town on Board",
        prompt:
          "Spreading money out won people over. Should France now help with bills, or build for the next twenty years?",
        opening: 10,
        leaves: {
          id: "fr_lights_on_in_the_square",
          name: "Lights on in the Square",
          description: "Small towns kept their shops and clinics.",
          effects: { approval: 1 },
        },
      },
      bad: {
        title: "Spread Too Thin",
        prompt:
          "Money went everywhere and few felt it. Should France help people with their bills, or put it into fewer, bigger works?",
        opening: 15,
        leaves: {
          id: "fr_half_finished_works",
          name: "Half-Finished Works",
          description: "Small projects wait for money that ran short.",
          effects: { investorConfidence: -1 },
        },
      },
    },
    right: {
      good: {
        title: "Cities That Can Carry It",
        prompt:
          "The big cities did well. Should they pay for help with bills everywhere, or for works that last?",
        opening: 15,
        leaves: {
          id: "fr_busy_cities",
          name: "Busy Cities",
          description: "Firms from abroad choose French cities.",
          effects: { investorConfidence: 1 },
        },
      },
      bad: {
        title: "The Road Past the Station",
        prompt:
          "The big cities took the money and other places felt it. Should France help people now, or build for later?",
        opening: -25,
        leaves: {
          id: "fr_closed_stations",
          name: "Closed Stations",
          description: "Small towns lost trains and patience.",
          effects: { approval: -1 },
        },
      },
    },
  },
} satisfies Record<string, QuestionOpenings>;
