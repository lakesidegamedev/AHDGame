// Build the macro-region shards for Iran, South Korea, Mexico and Taiwan:
// public/{ir,kr,mx,tw}-regions.json, matching each country's 2027 regions.
//
// Source: geoBoundaries gbOpen ADM1. Shared borders come from one file per
// country, so the dissolve leaves no gaps between regions.
// Run: node scripts/geo/build-direct-president-geo.mjs
import { writeFileSync } from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { topology } from "topojson-server";
import { merge as topoMerge } from "topojson-client";
import { fetchSource } from "./sources.mjs";
import { simplifyArc, rewind, roundGeometry } from "./geometry.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const ROUND = (v) => Math.round(v * 1e3) / 1e3;

/** Smallest island worth drawing, as a share of its region's largest landmass. */
const MIN_ISLET_SHARE = 0.001;
const ringArea = (ring) =>
  Math.abs(
    ring.reduce((sum, [x, y], i) => {
      const [nx, ny] = ring[(i + 1) % ring.length];
      return sum + x * ny - nx * y;
    }, 0) / 2
  );

const COUNTRIES = [
  {
    iso: "IRN",
    file: "ir-regions.json",
    minTriangle: 1.5e-3,
    regions: {
      IR_TEH: ["Tehran", "Alborz", "Qom", "Qazvin", "Markazi", "Semnan"],
      IR_KHU: ["Khuzestan", "Bushehr", "Hormozgan", "Ilam", "Lorestan"],
      IR_ISF: [
        "Isfahan",
        "Fars",
        "Yazd",
        "Chaharmahal and Bakhtiari",
        "Kohgiluyeh and Boyer-Ahmad",
      ],
      IR_KHO: [
        "Razavi Khorasan",
        "North Khorasan",
        "South Khorasan",
        "Sistan and Baluchestan",
        "Kerman",
        "Golestan",
      ],
      IR_AZE: [
        "East Azerbaijan",
        "West Azerbaijan",
        "Ardabil",
        "Zanjan",
        "Gilan",
        "Mazandaran",
        "Kurdistan",
        "Kermanshah",
        "Hamadan",
      ],
    },
  },
  {
    iso: "KOR",
    file: "kr-regions.json",
    minTriangle: 2e-4,
    regions: {
      KR_SEO: ["Seoul", "Incheon"],
      KR_GYE: ["Gyeonggi"],
      KR_BUS: ["Busan", "Daegu", "Ulsan", "North Gyeongsang", "South Gyeongsang"],
      KR_JEO: ["Gwangju", "North Jeolla", "South Jeolla", "Jeju"],
      KR_CHU: ["Daejeon", "Sejong", "North Chungcheong", "South Chungcheong"],
      KR_GAN: ["Gangwon"],
    },
  },
  {
    iso: "MEX",
    file: "mx-regions.json",
    minTriangle: 2e-3,
    regions: {
      MX_CEN: ["Distrito Federal", "Mexico", "Hidalgo", "Morelos", "Tlaxcala", "Puebla"],
      MX_NOR: [
        "Baja California",
        "Baja California Sur",
        "Sonora",
        "Chihuahua",
        "Coahuila de Zaragoza",
        "Nuevo Leon",
        "Tamaulipas",
        "Sinaloa",
        "Durango",
      ],
      MX_OCC: [
        "Jalisco",
        "Guanajuato",
        "Queretaro de Arteaga",
        "Aguascalientes",
        "San Luis Potosi",
        "Zacatecas",
        "Nayarit",
        "Colima",
        "Michoacan de Ocampo",
      ],
      MX_SUR: ["Guerrero", "Oaxaca", "Chiapas"],
      MX_PEN: ["Veracruz de Ignacio de la Llave", "Tabasco", "Campeche", "Yucatan", "Quintana Roo"],
    },
  },
  {
    iso: "TWN",
    file: "tw-regions.json",
    minTriangle: 5e-5,
    regions: {
      TW_NOR: [
        "Taipei",
        "New Taipei",
        "Keelung",
        "Taoyuan",
        "Hsinchu",
        "Hsinchu County",
        "Yilan County",
      ],
      TW_CEN: ["Miaoli County", "Taichung", "Changhua County", "Nantou County", "Yunlin County"],
      TW_SOU: ["Chiayi", "Chiayi County", "Tainan", "Kaohsiung", "Pingtung County"],
      TW_EAS: ["Hualien County", "Taitung County"],
      TW_OFF: ["Penghu", "Kinmen", "Matsu Islands"],
    },
  },
];

for (const { iso, file, minTriangle, regions } of COUNTRIES) {
  const { gj } = await fetchSource([
    {
      name: `${iso} ADM1`,
      url: `https://www.geoboundaries.org/api/current/gbOpen/${iso}/ADM1/`,
      indirect: true,
    },
  ]);
  const regionByUnit = new Map(
    Object.entries(regions).flatMap(([id, units]) => units.map((unit) => [unit, id]))
  );
  const seen = new Set();
  const objects = {};
  for (const feature of gj.features) {
    const unit = feature.properties?.shapeName;
    const id = regionByUnit.get(unit);
    if (!id) throw new Error(`${iso}: unmapped unit ${JSON.stringify(unit)}`);
    seen.add(unit);
    (objects[id] ??= { type: "FeatureCollection", features: [] }).features.push(feature);
  }
  const missing = [...regionByUnit.keys()].filter((unit) => !seen.has(unit));
  if (missing.length > 0) throw new Error(`${iso}: source lacks ${missing.join(", ")}`);

  const topo = topology(objects, 1e6);
  // Quantized arcs are deltas; decode to absolute coordinates before simplifying.
  const { scale, translate } = topo.transform;
  topo.arcs = topo.arcs.map((arc) => {
    let x = 0;
    let y = 0;
    return simplifyArc(
      arc.map(([dx, dy]) => {
        x += dx;
        y += dy;
        return [x * scale[0] + translate[0], y * scale[1] + translate[1]];
      }),
      minTriangle
    );
  });
  delete topo.transform;

  const features = Object.keys(regions)
    .sort()
    .map((id) => {
      const merged = topoMerge(topo, topo.objects[id].geometries);
      // Islets collapse to a sliver once simplified; a ring needs four points.
      const drawn = merged.coordinates
        .map((polygon) => polygon.filter((ring) => ring.length >= 4))
        .filter((polygon) => polygon.length > 0);
      const largest = Math.max(...drawn.map((polygon) => ringArea(polygon[0])));
      const coordinates = drawn.filter(
        (polygon) => ringArea(polygon[0]) >= largest * MIN_ISLET_SHARE
      );
      return {
        type: "Feature",
        id,
        properties: { id, regionCode: id },
        geometry: rewind(roundGeometry({ type: "MultiPolygon", coordinates }, ROUND)),
      };
    });
  const json = JSON.stringify({ type: "FeatureCollection", features });
  writeFileSync(path.resolve(here, "../../public", file), json + "\n");
  console.log(`${file}: ${features.length} regions, ${(json.length / 1024).toFixed(0)}KB`);
}
