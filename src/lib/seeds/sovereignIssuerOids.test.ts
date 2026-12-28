import { describe, expect, it } from "vitest";
import {
  JP_PUBLIC_CORPORATION_OID,
  JP_PUBLIC_CEO_OID,
  JP_PUBLIC_USER_OID,
  JP_PUBLIC_SEQUENTIAL_ID,
} from "@/lib/countries/jp/data/jpCorporations";
import {
  DE_PUBLIC_CORPORATION_OID,
  DE_PUBLIC_CEO_OID,
  DE_PUBLIC_USER_OID,
  DE_PUBLIC_SEQUENTIAL_ID,
} from "@/lib/countries/de/data/deCorporations";
import {
  IE_PUBLIC_CORPORATION_OID,
  IE_PUBLIC_CEO_OID,
  IE_PUBLIC_USER_OID,
  IE_PUBLIC_SEQUENTIAL_ID,
} from "@/lib/countries/ie/data/ieCorporations";
import {
  BR_PUBLIC_CORPORATION_OID,
  BR_PUBLIC_CEO_OID,
  BR_PUBLIC_USER_OID,
  BR_PUBLIC_SEQUENTIAL_ID,
} from "@/lib/countries/br/data/brCorporations";
import {
  CN_PUBLIC_CORPORATION_OID,
  CN_PUBLIC_CEO_OID,
  CN_PUBLIC_USER_OID,
  CN_PUBLIC_SEQUENTIAL_ID,
} from "@/lib/countries/cn/data/cnCorporations";
import {
  NG_PUBLIC_CORPORATION_OID,
  NG_PUBLIC_CEO_OID,
  NG_PUBLIC_USER_OID,
  NG_PUBLIC_SEQUENTIAL_ID,
} from "@/lib/countries/ng/data/ngCorporations";
import {
  FR_PUBLIC_CORPORATION_OID,
  FR_PUBLIC_CEO_OID,
  FR_PUBLIC_USER_OID,
  FR_PUBLIC_SEQUENTIAL_ID,
} from "@/lib/countries/fr/data/frCorporations";
import {
  RU_PUBLIC_CORPORATION_OID,
  RU_PUBLIC_CEO_OID,
  RU_PUBLIC_USER_OID,
  RU_PUBLIC_SEQUENTIAL_ID,
} from "@/lib/countries/ru/data/ruCorporations";
import {
  UKR_PUBLIC_CORPORATION_OID,
  UKR_PUBLIC_CEO_OID,
  UKR_PUBLIC_USER_OID,
  UKR_PUBLIC_SEQUENTIAL_ID,
} from "@/lib/countries/ukr/data/ukrCorporations";
import {
  IN_PUBLIC_CORPORATION_OID,
  IN_PUBLIC_CEO_OID,
  IN_PUBLIC_USER_OID,
  IN_PUBLIC_SEQUENTIAL_ID,
} from "@/lib/countries/in/data/inCorporations";
import {
  AU_PUBLIC_CORPORATION_OID,
  AU_PUBLIC_CEO_OID,
  AU_PUBLIC_USER_OID,
  AU_PUBLIC_SEQUENTIAL_ID,
} from "@/lib/countries/au/data/auCorporations";
import {
  KR_PUBLIC_CORPORATION_OID,
  KR_PUBLIC_CEO_OID,
  KR_PUBLIC_USER_OID,
  KR_PUBLIC_SEQUENTIAL_ID,
} from "@/lib/countries/kr/data/krCorporations";
import {
  TW_PUBLIC_CORPORATION_OID,
  TW_PUBLIC_CEO_OID,
  TW_PUBLIC_USER_OID,
  TW_PUBLIC_SEQUENTIAL_ID,
} from "@/lib/countries/tw/data/twCorporations";
import {
  SA_PUBLIC_CORPORATION_OID,
  SA_PUBLIC_CEO_OID,
  SA_PUBLIC_USER_OID,
  SA_PUBLIC_SEQUENTIAL_ID,
} from "@/lib/countries/sa/data/saCorporations";
import {
  IR_PUBLIC_CORPORATION_OID,
  IR_PUBLIC_CEO_OID,
  IR_PUBLIC_USER_OID,
  IR_PUBLIC_SEQUENTIAL_ID,
} from "@/lib/countries/ir/data/irCorporations";
import {
  MX_PUBLIC_CORPORATION_OID,
  MX_PUBLIC_CEO_OID,
  MX_PUBLIC_USER_OID,
  MX_PUBLIC_SEQUENTIAL_ID,
} from "@/lib/countries/mx/data/mxCorporations";
import {
  ZA_PUBLIC_CORPORATION_OID,
  ZA_PUBLIC_CEO_OID,
  ZA_PUBLIC_USER_OID,
  ZA_PUBLIC_SEQUENTIAL_ID,
} from "@/lib/countries/za/data/zaCorporations";
import {
  AR_PUBLIC_CORPORATION_OID,
  AR_PUBLIC_CEO_OID,
  AR_PUBLIC_USER_OID,
  AR_PUBLIC_SEQUENTIAL_ID,
} from "@/lib/countries/ar/data/arCorporations";

// One spec per seeded sovereign issuer. Each country's corporation/CEO/user
// ObjectIds and reserved sequentialId must be globally unique — a duplicate
// upserts one country's sovereign corporation over another's at seed time,
// orphaning the clobbered country's nationalized sectors (Nigeria reused
// China's …061 block + 900_007, wiping out China's NatCorp on live).
const SOVEREIGN_ISSUERS = [
  {
    countryId: "JP",
    corp: JP_PUBLIC_CORPORATION_OID,
    ceo: JP_PUBLIC_CEO_OID,
    user: JP_PUBLIC_USER_OID,
    seq: JP_PUBLIC_SEQUENTIAL_ID,
  },
  {
    countryId: "DE",
    corp: DE_PUBLIC_CORPORATION_OID,
    ceo: DE_PUBLIC_CEO_OID,
    user: DE_PUBLIC_USER_OID,
    seq: DE_PUBLIC_SEQUENTIAL_ID,
  },
  {
    countryId: "IE",
    corp: IE_PUBLIC_CORPORATION_OID,
    ceo: IE_PUBLIC_CEO_OID,
    user: IE_PUBLIC_USER_OID,
    seq: IE_PUBLIC_SEQUENTIAL_ID,
  },
  {
    countryId: "BR",
    corp: BR_PUBLIC_CORPORATION_OID,
    ceo: BR_PUBLIC_CEO_OID,
    user: BR_PUBLIC_USER_OID,
    seq: BR_PUBLIC_SEQUENTIAL_ID,
  },
  {
    countryId: "CN",
    corp: CN_PUBLIC_CORPORATION_OID,
    ceo: CN_PUBLIC_CEO_OID,
    user: CN_PUBLIC_USER_OID,
    seq: CN_PUBLIC_SEQUENTIAL_ID,
  },
  {
    countryId: "NG",
    corp: NG_PUBLIC_CORPORATION_OID,
    ceo: NG_PUBLIC_CEO_OID,
    user: NG_PUBLIC_USER_OID,
    seq: NG_PUBLIC_SEQUENTIAL_ID,
  },
  {
    countryId: "FR",
    corp: FR_PUBLIC_CORPORATION_OID,
    ceo: FR_PUBLIC_CEO_OID,
    user: FR_PUBLIC_USER_OID,
    seq: FR_PUBLIC_SEQUENTIAL_ID,
  },
  {
    countryId: "RU",
    corp: RU_PUBLIC_CORPORATION_OID,
    ceo: RU_PUBLIC_CEO_OID,
    user: RU_PUBLIC_USER_OID,
    seq: RU_PUBLIC_SEQUENTIAL_ID,
  },
  {
    countryId: "UKR",
    corp: UKR_PUBLIC_CORPORATION_OID,
    ceo: UKR_PUBLIC_CEO_OID,
    user: UKR_PUBLIC_USER_OID,
    seq: UKR_PUBLIC_SEQUENTIAL_ID,
  },
  {
    countryId: "IN",
    corp: IN_PUBLIC_CORPORATION_OID,
    ceo: IN_PUBLIC_CEO_OID,
    user: IN_PUBLIC_USER_OID,
    seq: IN_PUBLIC_SEQUENTIAL_ID,
  },
  {
    countryId: "AU",
    corp: AU_PUBLIC_CORPORATION_OID,
    ceo: AU_PUBLIC_CEO_OID,
    user: AU_PUBLIC_USER_OID,
    seq: AU_PUBLIC_SEQUENTIAL_ID,
  },
  {
    countryId: "KR",
    corp: KR_PUBLIC_CORPORATION_OID,
    ceo: KR_PUBLIC_CEO_OID,
    user: KR_PUBLIC_USER_OID,
    seq: KR_PUBLIC_SEQUENTIAL_ID,
  },
  {
    countryId: "TW",
    corp: TW_PUBLIC_CORPORATION_OID,
    ceo: TW_PUBLIC_CEO_OID,
    user: TW_PUBLIC_USER_OID,
    seq: TW_PUBLIC_SEQUENTIAL_ID,
  },
  {
    countryId: "SA",
    corp: SA_PUBLIC_CORPORATION_OID,
    ceo: SA_PUBLIC_CEO_OID,
    user: SA_PUBLIC_USER_OID,
    seq: SA_PUBLIC_SEQUENTIAL_ID,
  },
  {
    countryId: "IR",
    corp: IR_PUBLIC_CORPORATION_OID,
    ceo: IR_PUBLIC_CEO_OID,
    user: IR_PUBLIC_USER_OID,
    seq: IR_PUBLIC_SEQUENTIAL_ID,
  },
  {
    countryId: "MX",
    corp: MX_PUBLIC_CORPORATION_OID,
    ceo: MX_PUBLIC_CEO_OID,
    user: MX_PUBLIC_USER_OID,
    seq: MX_PUBLIC_SEQUENTIAL_ID,
  },
  {
    countryId: "ZA",
    corp: ZA_PUBLIC_CORPORATION_OID,
    ceo: ZA_PUBLIC_CEO_OID,
    user: ZA_PUBLIC_USER_OID,
    seq: ZA_PUBLIC_SEQUENTIAL_ID,
  },
  {
    countryId: "AR",
    corp: AR_PUBLIC_CORPORATION_OID,
    ceo: AR_PUBLIC_CEO_OID,
    user: AR_PUBLIC_USER_OID,
    seq: AR_PUBLIC_SEQUENTIAL_ID,
  },
];

describe("sovereign issuer seed identifiers", () => {
  it("assigns every country a globally unique ObjectId across corp/ceo/user", () => {
    const allOids = SOVEREIGN_ISSUERS.flatMap((s) => [s.corp, s.ceo, s.user]);
    const dupes = allOids.filter((oid, i) => allOids.indexOf(oid) !== i);
    expect(dupes).toEqual([]);
    expect(new Set(allOids).size).toBe(allOids.length);
  });

  it("assigns every country a unique reserved sequentialId", () => {
    const seqs = SOVEREIGN_ISSUERS.map((s) => s.seq);
    expect(new Set(seqs).size).toBe(seqs.length);
  });
});
