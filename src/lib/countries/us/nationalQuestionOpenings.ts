/** How each question is asked after the one before it went clearly well or badly. */
import type { QuestionOpenings } from "@/lib/nationalQuestion/rules/chapters";

export const UNITED_STATES_OPENINGS = {
  us_the_great_promise: {
    chapterId: "us_guns_or_butter",
    left: {
      good: {
        title: "The Promise Comes Home",
        prompt:
          "Leading the alliance made people proud. Should Washington now promise health care and schooling to all, or leave them to the states?",
        opening: -15,
        leaves: {
          id: "us_a_trusted_leader",
          name: "A Trusted Leader",
          description: "People believe the country does right abroad.",
          effects: { approval: 1 },
        },
      },
      bad: {
        title: "Bring the Money Home",
        prompt:
          "Leading the alliance wore people out. Should Washington spend on health and schools at home, or leave them to the states?",
        opening: -20,
        leaves: {
          id: "us_weary_of_the_world",
          name: "Weary of the World",
          description: "Families ask what faraway bases do for them.",
          effects: { approval: -1 },
        },
      },
    },
    right: {
      good: {
        title: "Share the Good Years",
        prompt:
          "Putting home first paid off. Should Washington guarantee health and schooling now, or let the states carry on?",
        opening: 10,
        leaves: {
          id: "us_new_kitchens_new_cars",
          name: "New Kitchens, New Cars",
          description: "People feel life getting easier.",
          effects: { approval: 1 },
        },
      },
      bad: {
        title: "Good Years for Some",
        prompt:
          "Putting home first left many out. Should Washington guarantee health and schooling to all, or trust the states?",
        opening: -25,
        leaves: {
          id: "us_left_off_the_list",
          name: "Left Off the List",
          description: "Some neighborhoods never saw the benefit.",
          effects: { approval: -1 },
        },
      },
    },
  },
  us_the_size_of_government: {
    chapterId: "us_the_great_promise",
    left: {
      good: {
        title: "A Promise Kept",
        prompt:
          "The national guarantee won people over. Should Washington build on it, or cut taxes now and do less?",
        opening: -15,
        leaves: {
          id: "us_care_you_can_count_on",
          name: "Care You Can Count On",
          description: "Families worry less about falling ill.",
          effects: { approval: 1 },
        },
      },
      bad: {
        title: "A Promise Too Far",
        prompt:
          "The national guarantee let people down. Should Washington mend it, or cut taxes and do less?",
        opening: 25,
        leaves: {
          id: "us_forms_and_queues",
          name: "Forms and Queues",
          description: "Offices take weeks to answer a letter.",
          effects: { investorConfidence: -1 },
        },
      },
    },
    right: {
      good: {
        title: "The States Did Fine",
        prompt:
          "Leaving it to the states worked. Should Washington now shrink too, or do more where states cannot?",
        opening: 20,
        leaves: {
          id: "us_good_neighbors",
          name: "Good Neighbors",
          description: "States borrow good ideas from each other.",
          effects: { approval: 1 },
        },
      },
      bad: {
        title: "Fifty Different Answers",
        prompt:
          "Leaving it to the states left gaps. Should Washington step in and do more, or cut taxes and stay out?",
        opening: -20,
        leaves: {
          id: "us_across_the_state_line",
          name: "Across the State Line",
          description: "Families move to find a better clinic.",
          effects: { approval: -1 },
        },
      },
    },
  },
  us_the_open_economy: {
    chapterId: "us_the_size_of_government",
    left: {
      good: {
        title: "Safe Enough to Compete",
        prompt:
          "Protecting the programs kept people's trust. Should America open its markets now, or shield workers as well?",
        opening: -10,
        leaves: {
          id: "us_something_to_fall_back_on",
          name: "Something to Fall Back On",
          description: "People take risks when the floor holds.",
          effects: { approval: 1 },
        },
      },
      bad: {
        title: "Programs Under Strain",
        prompt:
          "Protecting the programs left people impatient. Should open markets bring in growth, or should workers be shielded first?",
        opening: -15,
        leaves: {
          id: "us_heavy_paperwork",
          name: "Heavy Paperwork",
          description: "Firms spend their days on forms.",
          effects: { investorConfidence: -1 },
        },
      },
    },
    right: {
      good: {
        title: "Free to Trade",
        prompt:
          "Smaller government went well. Should America open its markets too, or make sure workers at home are looked after?",
        opening: -20,
        leaves: {
          id: "us_quick_to_start",
          name: "Quick to Start",
          description: "A new business opens in a week.",
          effects: { investorConfidence: 1 },
        },
      },
      bad: {
        title: "Who Looks After Us?",
        prompt:
          "Smaller government left many on their own. Should America shield workers from foreign goods, or open up and hope?",
        opening: 25,
        leaves: {
          id: "us_thin_help",
          name: "Thin Help",
          description: "Offices that once helped have closed.",
          effects: { approval: -1 },
        },
      },
    },
  },
  us_who_carries_the_risk: {
    chapterId: "us_the_open_economy",
    left: {
      good: {
        title: "Winners Can Share",
        prompt:
          "Open markets went well. Should the public now help people through hard times, or should they rely on themselves?",
        opening: 10,
        leaves: {
          id: "us_sold_around_the_world",
          name: "Sold Around the World",
          description: "American goods and ideas sell everywhere.",
          effects: { investorConfidence: 1 },
        },
      },
      bad: {
        title: "Who Paid for Cheap Goods?",
        prompt:
          "Open markets left many people angry. Should the public carry them through, or should they find their own way?",
        opening: -25,
        leaves: {
          id: "us_empty_plants",
          name: "Empty Plants",
          description: "Old factory towns wait for something new.",
          effects: { approval: -1 },
        },
      },
    },
    right: {
      good: {
        title: "Workers Who Hold On",
        prompt:
          "Shielding workers kept people's trust. Should the public share other risks too, or should people rely on themselves?",
        opening: -15,
        leaves: {
          id: "us_jobs_worth_keeping",
          name: "Jobs Worth Keeping",
          description: "Parents and children work at the same plant.",
          effects: { approval: 1 },
        },
      },
      bad: {
        title: "Dear at Home",
        prompt:
          "Shielding workers cost more than people liked. Should the public still share the risk, or should people rely on themselves?",
        opening: 15,
        leaves: {
          id: "us_costly_parts",
          name: "Costly Parts",
          description: "Firms pay more for what they cannot buy abroad.",
          effects: { investorConfidence: -1 },
        },
      },
    },
  },
  us_one_rule_or_fifty: {
    chapterId: "us_who_carries_the_risk",
    left: {
      good: {
        title: "A Net for Everyone",
        prompt:
          "Sharing the risk won people over. Should Washington set one rule for everyone, or can the states take it from here?",
        opening: -15,
        leaves: {
          id: "us_no_one_falls_far",
          name: "No One Falls Far",
          description: "People try new jobs without fear.",
          effects: { approval: 1 },
        },
      },
      bad: {
        title: "Too Much from Washington",
        prompt:
          "Sharing the risk left people resentful. Should Washington still set one rule, or let each state choose?",
        opening: 25,
        leaves: {
          id: "us_who_pays_for_whom",
          name: "Who Pays for Whom?",
          description: "Neighbors argue over who pays for whom.",
          effects: { approval: -1 },
        },
      },
    },
    right: {
      good: {
        title: "Let Us Be",
        prompt:
          "Standing on your own suited people. Should each state now choose its own rules, or is one rule fairer?",
        opening: 20,
        leaves: {
          id: "us_built_it_myself",
          name: "Built It Myself",
          description: "People take pride in what they built alone.",
          effects: { approval: 1 },
        },
      },
      bad: {
        title: "On Your Own Too Long",
        prompt:
          "Standing alone left many behind. Should Washington step in with one rule, or should each state find its answer?",
        opening: -20,
        leaves: {
          id: "us_one_bill_from_ruin",
          name: "One Bill from Ruin",
          description: "Families fear a single bad month.",
          effects: { approval: -1 },
        },
      },
    },
  },
} satisfies Record<string, QuestionOpenings>;
