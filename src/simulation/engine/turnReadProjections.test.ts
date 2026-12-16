import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const FAT_COLLECTIONS = ["npps", "corporateSectors", "legislationTypes"] as const;

/** Directories that only the turn reaches, plus hot helpers the turn calls. */
const TURN_PATH_ROOTS = ["src/lib/turn", "src/simulation"];
const TURN_PATH_FILES = [
  "src/lib/turnSystem.ts",
  "src/lib/moneySupply/snapshot.ts",
  "src/lib/cabinetNominationLifecycle.ts",
  "src/lib/nationalization/soeOperations.ts",
  "src/lib/nationalization/soeRemittance.ts",
  "src/lib/budget/publicEnterpriseRevenue.ts",
  "src/lib/economy/economicVitalSigns.ts",
  "src/lib/corporations/marketShare.ts",
  "src/lib/indexFunds/fundCron.ts",
  "src/lib/indexFunds/nppInvesting.ts",
  "src/lib/ledger/balanceSnapshot.ts",
];

const GETTER_COLLECTIONS = new Map<string, string>();
for (const collection of FAT_COLLECTIONS) {
  const capitalized = collection[0].toUpperCase() + collection.slice(1);
  GETTER_COLLECTIONS.set(`${collection}Collection`, collection);
  GETTER_COLLECTIONS.set(`get${capitalized}Collection`, collection);
}

function listSourceFiles(root: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(root)) {
    const full = join(root, entry);
    if (statSync(full).isDirectory()) {
      if (entry === "__tests__" || entry === "test-utils") continue;
      out.push(...listSourceFiles(full));
    } else if (full.endsWith(".ts") && !full.endsWith(".test.ts")) {
      out.push(full);
    }
  }
  return out;
}

interface Violation {
  file: string;
  line: number;
  collection: string;
}

function unwrap(expression: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(expression) || ts.isAwaitExpression(expression)) {
    expression = expression.expression;
  }
  return expression;
}

function resolveInitializer(expression: ts.Expression): ts.Expression {
  const value = unwrap(expression);
  if (!ts.isIdentifier(value)) return value;

  for (let scope: ts.Node | undefined = value.parent; scope; scope = scope.parent) {
    if (!ts.isBlock(scope) && !ts.isSourceFile(scope)) continue;
    for (const statement of scope.statements) {
      if (!ts.isVariableStatement(statement) || statement.pos > value.pos) continue;
      const declaration = statement.declarationList.declarations.find(
        (binding) => ts.isIdentifier(binding.name) && binding.name.text === value.text
      );
      if (declaration?.initializer) return unwrap(declaration.initializer);
    }
  }
  return value;
}

function readCollection(receiver: ts.Expression): string | undefined {
  const expression = resolveInitializer(receiver);
  if (!ts.isCallExpression(expression)) return;
  const callee = expression.expression;
  if (ts.isIdentifier(callee)) return GETTER_COLLECTIONS.get(callee.text);
  const name = expression.arguments[0];
  if (
    ts.isPropertyAccessExpression(callee) &&
    callee.name.text === "collection" &&
    name &&
    ts.isStringLiteralLike(name)
  ) {
    return FAT_COLLECTIONS.find((collection) => collection === name.text);
  }
}

function hasProjection(read: ts.CallExpression, method: "find" | "findOne"): boolean {
  const argument = read.arguments[1];
  const options = argument && resolveInitializer(argument);
  if (
    options &&
    ts.isObjectLiteralExpression(options) &&
    options.properties.some(
      (property) =>
        (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)) &&
        (ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name)) &&
        property.name.text === "projection"
    )
  ) {
    return true;
  }
  if (method === "findOne") return false;
  for (
    let step = read.parent;
    ts.isPropertyAccessExpression(step) && ts.isCallExpression(step.parent);
    step = step.parent.parent
  ) {
    if (step.name.text === "project") return true;
  }
  return false;
}

function findReads(source: string, file: string): Violation[] {
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const lines = source.split("\n");
  const violations: Violation[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const { name, expression } = node.expression;
      if (name.text === "find" || name.text === "findOne") {
        const collection = readCollection(expression);
        if (collection && !hasProjection(node, name.text)) {
          const { line } = ast.getLineAndCharacterOfPosition(expression.getStart(ast));
          const readLine = ast.getLineAndCharacterOfPosition(name.getStart(ast)).line;
          const marked = lines
            .slice(Math.max(0, line - 4), readLine + 1)
            .some((text) => text.includes(`// full-read(${collection}):`));
          if (!marked) violations.push({ file, line: line + 1, collection });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(ast);
  return violations;
}

export function findUnprojectedFatReads(repoRoot: string): Violation[] {
  const files = [
    ...TURN_PATH_ROOTS.flatMap((root) => listSourceFiles(join(repoRoot, root))),
    ...TURN_PATH_FILES.map((f) => join(repoRoot, f)),
  ];
  return files.flatMap((file) => findReads(readFileSync(file, "utf8"), relative(repoRoot, file)));
}

describe("turn-path reads of fat collections", () => {
  it("finds direct and repository reads when a nearby query has a projection", () => {
    const source = [
      'const rows = db.collection<Readonly<NPP>>("npps");',
      "await rows.findOne({});",
      "await nppsCollection(db).findOne({});",
      "await nppsCollection(db).findOne({}, { projection: { party: 1 } });",
      "await (await getCorporateSectorsCollection(db)).find({}).toArray();",
      "await legislationTypesCollection(db).find({}).project({ label: 1 }).toArray();",
      "export {};",
    ].join("\n");

    expect(findReads(source, "phase.ts")).toEqual([
      { file: "phase.ts", line: 2, collection: "npps" },
      { file: "phase.ts", line: 3, collection: "npps" },
      { file: "phase.ts", line: 5, collection: "corporateSectors" },
    ]);
  });

  it("recognizes shared options and reasons attached to the read", () => {
    const source = [
      "const projection = { party: 1 };",
      "const options = { projection };",
      "await nppsCollection(db).findOne({}, options);",
      "await legislationTypesCollection(db)",
      "// full-read(legislationTypes): Price authored policy effects.",
      ".find({}).toArray();",
    ].join("\n");

    expect(findReads(source, "phase.ts")).toEqual([]);
  });

  it("project, or say why they need the whole document", () => {
    const violations = findUnprojectedFatReads(process.cwd());
    const report = violations.map((v) => `  ${v.file}:${v.line}  ${v.collection}`).join("\n");
    expect(
      violations,
      `Unprojected reads of fat collections on the turn path:\n${report}\n` +
        `Add a projection, or a "// full-read(<collection>): <reason>" comment above the read.`
    ).toEqual([]);
  });
});
