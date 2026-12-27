import ts from "typescript";

/** @type {Map<string, "ok" | "allowed" | "error" | "denial" | "permission" | "present">} */
export const AUTH_OUTCOMES = new Map([
  ["requireAuth", "ok"],
  ["requireBasicAuth", "ok"],
  ["requireAuthWithCharacter", "ok"],
  ["requireHumanSession", "ok"],
  ["requireHumanSessionWithCharacter", "ok"],
  ["requireAdmin", "ok"],
  ["requireAdminOrApiKey", "ok"],
  ["requireModerator", "ok"],
  ["requireForeignMinister", "ok"],
  ["requireTradeMinister", "ok"],
  ["requireMinister", "ok"],
  ["requireBotApiAccess", "ok"],
  ["requireUserApiKey", "ok"],
  ["requireCeoOrDirectingParent", "ok"],
  ["requireCommandingGeneral", "ok"],
  ["requirePeaceNegotiator", "ok"],
  ["resolveWriteContext", "ok"],
  ["authorizeBattleAction", "error"],
  ["requireDefenceHolder", "error"],
  ["requireAntagonistToken", "ok"],
  ["requireWorldAccessToken", "ok"],
  ["canNominateForFomcSeat", "allowed"],
  ["requireCron", "permission"],
  ["requireBotToken", "permission"],
  ["requireAskToken", "permission"],
  ["requireLakesideToken", "permission"],
  ["requireSingleplayer", "denial"],
  ["requireConfirmedSecretary", "denial"],
  ["requireSupportPreviewServiceAuth", "denial"],
]);

export const ASYNC_GUARDS = new Set([
  ...[...AUTH_OUTCOMES]
    .filter(([, outcome]) => outcome === "ok" || outcome === "error")
    .map(([name]) => name),
  "parseAndVerifyPatreonWebhook",
  "parseJsonBody",
  "parseFormData",
  "getAuthUser",
  "getAuthUserWithCharacter",
  "getAuthUserFromToken",
  "getAuthAdmin",
  "getAuthModerator",
  "verifyAuth",
  "verifyAuthToken",
  "validateUserApiKey",
]);

const PROMISE_COMBINATORS = new Set(["all", "allSettled", "race", "any"]);

function isProperlyHandled(node) {
  const parent = node.parent;
  if (!parent) return false;

  if (parent.type === "AwaitExpression" || parent.type === "ReturnStatement") return true;
  if (
    parent.type === "ConditionalExpression" &&
    (parent.consequent === node || parent.alternate === node)
  ) {
    return isProperlyHandled(parent);
  }
  if (
    parent.type === "CallExpression" &&
    parent.callee.type === "Identifier" &&
    parent.callee.name === "expect" &&
    parent.parent?.type === "MemberExpression" &&
    parent.parent.object === parent &&
    parent.parent.property.type === "Identifier" &&
    (parent.parent.property.name === "resolves" || parent.parent.property.name === "rejects")
  ) {
    return true;
  }
  if (parent.type === "ArrowFunctionExpression" && parent.body === node) return true;
  if (parent.type === "UnaryExpression" && parent.operator === "void") return true;
  if (
    parent.type === "MemberExpression" &&
    parent.object === node &&
    parent.property.type === "Identifier" &&
    ["then", "catch", "finally"].includes(parent.property.name)
  ) {
    return true;
  }
  return (
    parent.type === "ArrayExpression" &&
    parent.parent?.type === "CallExpression" &&
    parent.parent.callee.type === "MemberExpression" &&
    parent.parent.callee.object.type === "Identifier" &&
    parent.parent.callee.object.name === "Promise" &&
    parent.parent.callee.property.type === "Identifier" &&
    PROMISE_COMBINATORS.has(parent.parent.callee.property.name)
  );
}

function isTransparent(node) {
  return (
    ts.isParenthesizedExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node)
  );
}

function unwrap(node) {
  while (isTransparent(node)) node = node.expression;
  return node;
}

function callValue(call) {
  let value = call;
  let awaited = false;
  for (;;) {
    const parent = value.parent;
    if (ts.isAwaitExpression(parent)) {
      awaited = true;
    } else if (
      ts.isConditionalExpression(parent) &&
      parent.whenTrue === value &&
      parent.whenFalse.kind === ts.SyntaxKind.NullKeyword
    ) {
      value = parent;
      continue;
    } else if (
      ts.isPropertyAccessExpression(parent) &&
      parent.name.text === "catch" &&
      ts.isCallExpression(parent.parent)
    ) {
      value = parent.parent;
      continue;
    } else if (!isTransparent(parent)) {
      return { value, awaited };
    }
    value = parent;
  }
}

function exits(statement) {
  if (!statement) return false;
  if (ts.isReturnStatement(statement) || ts.isThrowStatement(statement)) return true;
  if (ts.isBlock(statement)) return statement.statements.some(exits);
  return (
    ts.isIfStatement(statement) && exits(statement.thenStatement) && exits(statement.elseStatement)
  );
}

function checksFallbackCredential(statement) {
  if (!statement || !ts.isBlock(statement)) return false;
  for (const step of statement.statements) {
    if (!ts.isVariableStatement(step)) continue;
    for (const { initializer } of step.declarationList.declarations) {
      if (!initializer) continue;
      let candidate = unwrap(initializer);
      if (
        ts.isConditionalExpression(candidate) &&
        candidate.whenFalse.kind === ts.SyntaxKind.NullKeyword
      )
        candidate = unwrap(candidate.whenTrue);
      if (!ts.isAwaitExpression(candidate)) continue;
      const call = unwrap(candidate.expression);
      if (!ts.isCallExpression(call)) continue;
      // The scheduler can fall back to an admin session, and the client to a bridge token.
      if (identity(call.expression, "requireAdmin") && authOutcomeEnforced(call, "ok", true))
        return true;
      if (
        identity(call.expression, "getAuthUserFromToken") &&
        authOutcomeEnforced(call, "present", true)
      )
        return true;
    }
  }
  return false;
}

function propertyName(node) {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression))
    return node.argumentExpression.text;
  return undefined;
}

function identity(node, name) {
  return ts.isIdentifier(node) && node.text === name;
}

function isOptionalAccess(node, matchesValue) {
  while (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
    if (node.questionDotToken && matchesValue(unwrap(node.expression))) return true;
    node = unwrap(node.expression);
  }
  return false;
}

/** Evaluate only tests whose truth value follows from a denied result. */
function branchOnDenial(node, matchesValue, field, outcome) {
  const expression = unwrap(node);
  const deniedIsTruthy = outcome === "denial" || outcome === "error";
  const matches = (part) => {
    part = unwrap(part);
    return field
      ? propertyName(part) === field && matchesValue(unwrap(part.expression))
      : matchesValue(part);
  };
  if (matches(expression)) return deniedIsTruthy;
  if (outcome === "present" && isOptionalAccess(expression, matchesValue)) return false;
  if (
    ts.isPrefixUnaryExpression(expression) &&
    expression.operator === ts.SyntaxKind.ExclamationToken
  ) {
    const test = branchOnDenial(expression.operand, matchesValue, field, outcome);
    return test === undefined ? undefined : !test;
  }
  if (!ts.isBinaryExpression(expression)) return undefined;
  const { left, operatorToken, right } = expression;
  const operator = operatorToken.kind;
  if (
    operator === ts.SyntaxKind.InKeyword &&
    ts.isStringLiteral(left) &&
    matchesValue(unwrap(right)) &&
    ((left.text === field && outcome === "error") || (left.text === "response" && outcome === "ok"))
  ) {
    return true;
  }
  if (operator === ts.SyntaxKind.InstanceOfKeyword && outcome === "denial" && matches(left))
    return identity(right, "Response") || identity(right, "NextResponse") ? true : undefined;

  if (
    operator === ts.SyntaxKind.AmpersandAmpersandToken ||
    operator === ts.SyntaxKind.BarBarToken
  ) {
    const onLeft = branchOnDenial(left, matchesValue, field, outcome);
    const onRight = branchOnDenial(right, matchesValue, field, outcome);
    const decisive = operator === ts.SyntaxKind.BarBarToken;
    if (onLeft === decisive || onRight === decisive) return decisive;
    return onLeft === onRight ? onLeft : undefined;
  }

  const equals =
    operator === ts.SyntaxKind.EqualsEqualsToken ||
    operator === ts.SyntaxKind.EqualsEqualsEqualsToken;
  const differs =
    operator === ts.SyntaxKind.ExclamationEqualsToken ||
    operator === ts.SyntaxKind.ExclamationEqualsEqualsToken;
  if (!equals && !differs) return undefined;
  const compared = matches(left) ? unwrap(right) : matches(right) ? unwrap(left) : undefined;
  if (!compared) return undefined;
  if (outcome === "ok" || outcome === "allowed" || outcome === "permission") {
    if (compared.kind === ts.SyntaxKind.FalseKeyword) return equals;
    if (compared.kind === ts.SyntaxKind.TrueKeyword) return differs;
  }
  if (outcome === "present" || outcome === "denial" || outcome === "error") {
    if (compared.kind === ts.SyntaxKind.NullKeyword || identity(compared, "undefined")) {
      return outcome === "present" ? equals : differs;
    }
  }
  return undefined;
}

function handlesDenial(statement, matchesValue, field, outcome) {
  if (!ts.isIfStatement(statement)) return false;
  const result = branchOnDenial(statement.expression, matchesValue, field, outcome);
  if (result === undefined) return false;
  const denied = result ? statement.thenStatement : statement.elseStatement;
  return exits(denied) || checksFallbackCredential(denied);
}

/**
 * Match a direct check or a subsequent exit in the declaration's block.
 * @param {import("typescript").CallExpression} call
 * @param {NonNullable<ReturnType<typeof AUTH_OUTCOMES.get>>} outcome
 * @param {boolean} async
 */
export function authOutcomeEnforced(call, outcome, async) {
  const { value, awaited } = callValue(call);
  if (async && !awaited) return false;
  let field = ["ok", "allowed", "error"].includes(outcome) ? outcome : undefined;
  const declaration = value.parent;
  if (
    ts.isVariableDeclaration(declaration) &&
    ts.isVariableDeclarationList(declaration.parent) &&
    ts.isVariableStatement(declaration.parent.parent) &&
    ts.isBlock(declaration.parent.parent.parent)
  ) {
    const statement = declaration.parent.parent;
    const block = statement.parent;
    let binding = declaration.name;
    if (field && ts.isObjectBindingPattern(binding)) {
      const element = binding.elements.find(
        ({ propertyName, name, initializer }) =>
          !initializer && identity(propertyName ?? name, field)
      );
      if (!element) return false;
      binding = element.name;
      field = undefined;
    }
    if (!ts.isIdentifier(binding)) return false;
    const next = block.statements.indexOf(statement) + 1;
    const checks =
      declaration.parent.flags & ts.NodeFlags.Const
        ? block.statements.slice(next)
        : block.statements.slice(next, next + 1);
    for (const statement of checks) {
      if (handlesDenial(statement, (part) => identity(part, binding.text), field, outcome))
        return true;
      if (exits(statement)) break;
    }
    return false;
  }

  let test = value.parent;
  while (ts.isExpressionNode(test)) test = test.parent;
  return handlesDenial(test, (part) => part === unwrap(value), field, outcome);
}

/** @param {import("typescript").CallExpression} call @param {string} name */
export function routeAuthOutcomeHandled(call, name) {
  const outcome = AUTH_OUTCOMES.get(name);
  return !outcome || authOutcomeEnforced(call, outcome, ASYNC_GUARDS.has(name));
}

function astNodeForCall(node, source) {
  const [start, end] = node.range;
  const find = (part) => {
    if (part.getStart(source) > start || part.end < end) return undefined;
    if (ts.isCallExpression(part) && part.getStart(source) === start && part.end === end)
      return part;
    return ts.forEachChild(part, find);
  };
  return find(source);
}

/** @type {import("eslint").Rule.RuleModule} */
const rule = {
  meta: {
    type: "problem",
    docs: {
      description: "Require callers to await async guards and handle auth denials in routes",
      category: "Possible Errors",
      recommended: true,
    },
    messages: {
      mustAwait: "`{{name}}()` returns a Promise. Await it or forward the Promise to the caller.",
      mustEnforce: "Handle the denial from `{{name}}()` with a return or throw.",
    },
    schema: [],
  },
  create(context) {
    const { sourceCode } = context;
    const filename = context.filename.replaceAll("\\", "/");
    const isRoute = ["route.ts", "route.tsx", "route.js", "route.jsx"].some((file) =>
      filename.endsWith("/" + file)
    );
    const aliases = new Map();
    let source;
    return {
      ImportSpecifier(node) {
        if (node.imported.type === "Identifier") aliases.set(node.local.name, node.imported.name);
      },
      CallExpression(node) {
        const { callee } = node;
        const identifier =
          callee.type === "MemberExpression" && !callee.computed ? callee.property : callee;
        if (identifier.type !== "Identifier") return;
        const name =
          callee === identifier
            ? (aliases.get(identifier.name) ?? identifier.name)
            : identifier.name;
        const async = ASYNC_GUARDS.has(name);
        if (async && !isProperlyHandled(node)) {
          context.report({ node, messageId: "mustAwait", data: { name } });
          return;
        }
        const outcome = AUTH_OUTCOMES.get(name);
        if (!isRoute || !outcome) return;
        const mapped = sourceCode.parserServices?.esTreeNodeToTSNodeMap?.get(node);
        const call = mapped?.parent
          ? mapped
          : astNodeForCall(
              node,
              (source ??= ts.createSourceFile(
                filename,
                sourceCode.text,
                ts.ScriptTarget.Latest,
                true
              ))
            );
        if (call && routeAuthOutcomeHandled(call, name)) return;
        context.report({ node, messageId: "mustEnforce", data: { name } });
      },
    };
  },
};

export default rule;
