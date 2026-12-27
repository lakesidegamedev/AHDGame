/**
 * Authentic 2027 named military formation rosters for expanded Realpolitik
 * countries (IN, AU, KR, TW). Entry arrays align 1-to-1 with each country's
 * `*_ORDERS_OF_BATTLE` counts per branchId and unit type.
 */

type UnitNameMap = Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>;

export const NAMED_UNIT_ROSTERS_2027: Readonly<Record<string, UnitNameMap>> = {
  IN: {
    army: {
      "Infantry Division": [
        "XIV Fire and Fury Corps (Leh)",
        "XV Chinar Corps (Srinagar)",
        "XVI White Knight Corps (Nagrota)",
        "III Spear Corps (Dimapur)",
        "IV Gajraj Corps (Tezpur)",
        "XXXIII Trishakti Corps (Sukna)",
        "XII Konark Corps (Jodhpur)",
        "XVII Mountain Strike Corps (Panagarh)",
      ],
      "Armored Division": [
        "I Strike Corps (Mathura)",
        "II Kharga Corps (Ambala)",
        "XXI Sudarshan Chakra Corps (Bhopal)",
        "31st White Tiger Armoured Division (Jhansi)",
      ],
      "Mechanized Brigade": [
        "14th Rapid Infantry Brigade (Dehradun)",
        "18th Mechanized Brigade (Bikaner)",
        "23rd Infantry Brigade (Ranchi)",
        "47th Mechanized Brigade (Patiala)",
        "54th Bison Brigade (Secunderabad)",
        "123rd Mechanized Brigade (Ahmednagar)",
      ],
      "Artillery Regiment": [
        "40th Artillery Division (Ambala)",
        "41st Artillery Division (Pune)",
        "42nd Artillery Division (Jaipur)",
        "101st Field Artillery Brigade (Nashik)",
      ],
      "Air Defense Battalion": [
        "610th Air Defence Brigade (Jodhpur)",
        "615th Air Defence Brigade (Agra)",
      ],
      "Special Forces Group": ["Para SF Group (Nahan & Agra)"],
    },
    navy: {
      "Carrier Strike Group": [
        "INS Vikrant Carrier Strike Group (Kochi)",
        "INS Vikramaditya Carrier Strike Group (Karwar)",
      ],
      "Guided-Missile Destroyer": [
        "15A Kolkata Destroyer Squadron (Mumbai)",
        "15B Visakhapatnam Destroyer Squadron (Mumbai)",
        "Delhi-Class Destroyer Squadron (Visakhapatnam)",
      ],
      "Frigate Squadron": [
        "Shivalik-Class Frigate Squadron (Visakhapatnam)",
        "Talwar-Class Frigate Squadron (Mumbai)",
        "Nilgiri-Class Frigate Squadron (Karwar)",
        "Brahmaputra-Class Frigate Squadron (Kochi)",
      ],
      "Attack Submarine": [
        "INS Arihant SSBN Squadron (Visakhapatnam)",
        "Kalvari-Class Submarine Squadron (Mumbai)",
        "Sindhughosh-Class Submarine Squadron (Visakhapatnam)",
        "Shishumar-Class Submarine Squadron (Karwar)",
      ],
    },
    airforce: {
      "Fighter Wing": [
        "No. 17 Golden Arrows Wing (Ambala)",
        "No. 45 Flying Daggers Wing (Sulur)",
        "No. 101 Falcons Wing (Hasimara)",
        "No. 222 Tigersharks Wing (Thanjavur)",
        "No. 30 Rhinos Wing (Pune)",
        "No. 7 Battle Axes Wing (Gwalior)",
      ],
      "Airlift Wing": [
        "No. 81 Skylords Heavy Lift Wing (Hindon)",
        "No. 77 Veiled Vipers Transport Wing (Agra)",
      ],
      "Air Defense Wing": [
        "Western Air Command Integrated AD Wing (Palam)",
        "Eastern Air Command Integrated AD Wing (Shillong)",
      ],
    },
  },
  AU: {
    army: {
      "Infantry Division": [
        "1st Division (Gallipoli Barracks, Brisbane)",
        "2nd Division (Randwick Barracks, Sydney)",
      ],
      "Mechanized Brigade": [
        "1st Armoured Brigade (Robertson Barracks, Darwin)",
        "3rd Brigade (Lavarack Barracks, Townsville)",
      ],
      "Artillery Regiment": ["1st Regiment, Royal Australian Artillery (Enoggera)"],
      "Special Forces Group": ["Special Operations Command (SASR, Campbell Barracks)"],
    },
    navy: {
      "Guided-Missile Destroyer": ["HMAS Hobart Destroyer Squadron (Fleet Base East)"],
      "Frigate Squadron": [
        "Anzac-Class Frigate Group East (Sydney)",
        "Anzac-Class Frigate Group West (HMAS Stirling)",
      ],
      "Attack Submarine": [
        "HMAS Collins Submarine Squadron (Garden Island WA)",
        "HMAS Waller Submarine Squadron (Garden Island WA)",
      ],
      "Amphibious Group": ["HMAS Canberra Amphibious Task Group (Sydney)"],
    },
    airforce: {
      "Fighter Wing": [
        "No. 81 Fighter Wing (RAAF Williamtown)",
        "No. 82 Strike Wing (RAAF Amberley)",
        "No. 75 Squadron Wing (RAAF Tindal)",
      ],
      "Airlift Wing": [
        "No. 84 Transport Wing (RAAF Richmond)",
        "No. 86 Strategic Lift Wing (RAAF Amberley)",
      ],
      "Air Defense Wing": ["No. 41 Surveillance and Control Wing (RAAF Williamtown)"],
    },
  },
  KR: {
    army: {
      "Infantry Division": [
        "1st Forward Infantry Division (Paju)",
        "3rd White Skull Division (Cheorwon)",
        "6th Blue Star Division (Cheorwon)",
        "25th Flying Dragon Division (Yangju)",
        "39th Chungmu Reserve Division (Haman)",
      ],
      "Mechanized Brigade": [
        "Capital Mechanized Infantry Division (Gapyeong)",
        "8th Gidong Mechanized Brigade (Yangju)",
        "11th Hwarang Mechanized Division (Hongcheon)",
        "20th Armored Mechanized Brigade (Yangpyeong)",
        "30th Pilsung Mechanized Brigade (Paju)",
      ],
      "Armored Division": ["7th Mobile Corps (Icheon)", "1st Armored Brigade (Pocheon)"],
      "Artillery Regiment": [
        "1st Field Artillery Brigade (Paju)",
        "2nd Field Artillery Brigade (Hwacheon)",
        "5th Field Artillery Brigade (Pocheon)",
        "6th Field Artillery Brigade (Yeoncheon)",
      ],
      "Air Defense Battalion": [
        "1st Air Defense Artillery Brigade (Seoul Capital)",
        "2nd Air Defense Artillery Brigade (Cheongju)",
      ],
      "Special Forces Group": ["ROK Special Warfare Command (Icheon)"],
    },
    navy: {
      "Guided-Missile Destroyer": [
        "ROKS Sejong the Great Destroyer Squadron (Jeju)",
        "ROKS Jeongjo the Great Aegis Squadron (Busan)",
        "Chungmugong Yi Sun-sin Destroyer Squadron (Jinhae)",
      ],
      "Frigate Squadron": [
        "Daegu-Class Frigate Squadron (Donghae)",
        "Incheon-Class Frigate Squadron (Pyeongtaek)",
        "Chungnam-Class Frigate Squadron (Mokpo)",
        "Ulsan-Class Patrol Squadron (Jinhae)",
      ],
      "Attack Submarine": [
        "ROKS Dosan Ahn Changho Submarine Flotilla (Jinhae)",
        "Son Won-il Class Submarine Squadron (Jinhae)",
        "Chang Bogo Class Submarine Squadron (Jinhae)",
      ],
    },
    airforce: {
      "Fighter Wing": [
        "11th Fighter Wing (Daegu)",
        "17th Fighter Wing (Cheongju)",
        "19th Fighter Wing (Chungju)",
        "20th Fighter Wing (Seosan)",
        "10th Fighter Wing (Suwon)",
      ],
      "Airlift Wing": ["15th Special Missions Wing (Seoul Air Base)"],
      "Air Defense Wing": [
        "Air Defense Missile Command North (Osan)",
        "Air Defense Missile Command South (Daegu)",
      ],
    },
  },
  TW: {
    army: {
      "Infantry Division": [
        "6th Army Corps (Taoyuan)",
        "10th Army Corps (Taichung)",
        "8th Army Corps (Kaohsiung)",
      ],
      "Mechanized Brigade": [
        "269th Mechanized Infantry Brigade (Yangmei)",
        "333rd Mechanized Infantry Brigade (Pingtung)",
        "234th Mechanized Infantry Brigade (Taichung)",
        "Guan-Du Area Command Brigade (Taipei)",
      ],
      "Armored Division": ["542nd Armored Brigade (Hukou)", "586th Armored Brigade (Houli)"],
      "Artillery Regiment": [
        "21st Artillery Command (Taoyuan)",
        "43rd Artillery Command (Kaohsiung)",
        "58th Artillery Command (Taichung)",
      ],
      "Air Defense Battalion": [
        "Patriot Air Defense Battalion (Taipei)",
        "Tien Kung Air Defense Battalion (Taichung)",
        "Tien Kung Air Defense Battalion (Kaohsiung)",
      ],
    },
    navy: {
      "Guided-Missile Destroyer": [
        "ROCS Kee Lung Destroyer Squadron (Suao)",
        "ROCS Tso Ying Destroyer Squadron (Zuoying)",
      ],
      "Frigate Squadron": [
        "Cheng Kung-Class Frigate Flotilla (Penghu)",
        "Kang Ding-Class Frigate Flotilla (Zuoying)",
        "Chi Yang-Class Frigate Flotilla (Keelung)",
        "Tuo Chiang-Class Corvette Flotilla (Suao)",
      ],
      "Attack Submarine": [
        "ROCS Hai Kun Submarine Squadron (Zuoying)",
        "Chien Lung-Class Submarine Squadron (Zuoying)",
      ],
    },
    airforce: {
      "Fighter Wing": [
        "2nd Tactical Fighter Wing (Hsinchu)",
        "4th Tactical Fighter Wing (Chiayi)",
        "5th Tactical Fighter Wing (Hualien)",
        "1st Tactical Fighter Wing (Tainan)",
      ],
      "Air Defense Wing": [
        "Air Force Air Defense Command North (Taipei)",
        "Air Force Air Defense Command South (Kaohsiung)",
      ],
      "Airlift Wing": ["6th Mixed Transport Wing (Pingtung)"],
    },
  },
};

export function resolveNamedUnit2027(
  countryId: string,
  branchId: string,
  unitType: string,
  indexWithinType: number,
  era?: string
): string | null {
  if (era !== "2027") return null;
  const list = NAMED_UNIT_ROSTERS_2027[countryId]?.[branchId]?.[unitType];
  if (!list || indexWithinType >= list.length) return null;
  return list[indexWithinType] ?? null;
}
