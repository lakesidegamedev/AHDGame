import test from "node:test";
import assert from "node:assert/strict";
import {
  findDevelopmentQualification,
  findPullRequestQualification,
  findStagingQualification,
} from "./staging-qualification.mjs";

const sha = (letter) => letter.repeat(40);
const repo = "example/game";
const now = Date.parse("2026-10-14T12:00:00Z");
function fixture() {
  const head = sha("a"),
    merge = sha("b"),
    tree = sha("c"),
    dev = sha("d"),
    trusted = sha("e");
  const repository = { id: 9, full_name: repo, default_branch: "development" };
  const side = (ref, commit) => ({ ref, sha: commit, repo: repository });
  const promotion = {
    number: 30,
    state: "open",
    head: side("staging", head),
    base: side("main", sha("f")),
    merge_commit_sha: merge,
  };
  const previous = {
    number: 20,
    state: "closed",
    merged_at: "2026-10-14T11:00:00Z",
    head: side("development", dev),
    base: side("staging", sha("f")),
    merge_commit_sha: head,
  };
  const jobName = `qualified-development-staging-tree-${tree}`;
  const run = {
    id: 100,
    run_attempt: 1,
    workflow_id: 50,
    path: ".github/workflows/ci.yml",
    event: "pull_request",
    head_branch: "development",
    head_sha: dev,
    status: "completed",
    conclusion: "success",
    check_suite_id: 200,
    updated_at: "2026-10-14T10:59:00Z",
    repository,
    head_repository: repository,
  };
  const jobs = {
    total_count: 2,
    jobs: [
      { name: "lint", status: "completed", conclusion: "success" },
      {
        id: 300,
        name: "verify",
        steps: [{ name: jobName, status: "completed", conclusion: "success" }],
        status: "completed",
        conclusion: "success",
        check_run_url: `https://api.github.com/repos/${repo}/check-runs/300`,
      },
    ],
  };
  const check = {
    id: 300,
    name: "verify",
    head_sha: dev,
    status: "completed",
    conclusion: "success",
    check_suite: { id: 200 },
    app: { id: 15368, slug: "github-actions" },
    details_url: `https://github.com/${repo}/actions/runs/100/job/300`,
  };
  const security = Object.fromEntries(
    ["semgrep.yml", "dependency-review.yml"].map((file, index) => {
      const context = index === 0 ? "custom-rules" : "dependency-review";
      const id = 101 + index,
        jobId = 301 + index;
      return [
        file,
        {
          info: { id: 51 + index, path: `.github/workflows/${file}`, state: "active" },
          run: {
            ...run,
            id,
            workflow_id: 51 + index,
            path: `.github/workflows/${file}`,
            check_suite_id: 201 + index,
          },
          jobs: {
            total_count: 1,
            jobs: [
              {
                id: jobId,
                name: context,
                status: "completed",
                conclusion: "success",
                check_run_url: `https://api.github.com/repos/${repo}/check-runs/${jobId}`,
                steps: [
                  { name: `qualified-tree-${tree}`, status: "completed", conclusion: "success" },
                ],
              },
            ],
          },
          check: {
            ...check,
            id: jobId,
            name: context,
            check_suite: { id: 201 + index },
            details_url: `https://github.com/${repo}/actions/runs/${id}/job/${jobId}`,
          },
        },
      ];
    })
  );
  const commits = Object.fromEntries(
    [head, merge, trusted, dev].map((id) => [id, { sha: id, commit: { tree: { sha: tree } } }])
  );
  const blobs = {
    ".github/workflows/ci.yml": sha("1"),
    "scripts/ci/staging-qualification.mjs": sha("2"),
    ".github/workflows/semgrep.yml": sha("3"),
    ".github/workflows/dependency-review.yml": sha("4"),
  };
  const calls = [];
  const state = {
    promotion,
    previous,
    run,
    jobs,
    check,
    commits,
    blobs,
    repository,
    security,
    development: { name: "development", protected: true, commit: { sha: sha("9") } },
    comparison: { status: "ahead", base_commit: { sha: dev }, merge_base_commit: { sha: dev } },
    rules: [
      {
        type: "required_status_checks",
        parameters: {
          required_status_checks: ["verify", "custom-rules", "dependency-review"].map(
            (context) => ({ context })
          ),
        },
      },
    ],
  };
  const api = async (path) => {
    calls.push(path);
    if (path === "") return state.repository;
    if (path === "rules/branches/staging" || path === "rules/branches/development")
      return state.rules;
    if (path === "branches/development") return state.development;
    if (path.startsWith("compare/")) return state.comparison;
    for (const [file, gate] of Object.entries(state.security)) {
      if (path === `actions/workflows/${file}`) return gate.info;
      if (path.startsWith(`actions/workflows/${file}/runs?`)) return { workflow_runs: [gate.run] };
      if (path === `actions/runs/${gate.run.id}/attempts/1/jobs?per_page=100`) return gate.jobs;
      if (path === `check-runs/${gate.check.id}`) return gate.check;
    }
    if (path === "pulls/30") return state.promotion;
    if (path === "actions/workflows/ci.yml")
      return { id: 50, path: ".github/workflows/ci.yml", state: "active" };
    if (path.startsWith("contents/")) return { sha: state.blobs[path.slice(9).split("?ref=")[0]] };
    if (path === "commits/development") return { sha: trusted };
    if (path === `commits/${head}/pulls?per_page=30`) return [state.previous];
    if (path === `commits/${merge}/pulls?per_page=30`)
      return [{ ...state.promotion, state: "closed", merged_at: "2026-10-14T11:30:00Z" }];
    if (path.startsWith("commits/")) return state.commits[path.slice(8)];
    if (path.startsWith("actions/workflows/ci.yml/runs?"))
      return { total_count: 1, workflow_runs: [state.run] };
    if (path === "actions/runs/100/attempts/1/jobs?per_page=100") return state.jobs;
    if (path === "check-runs/300") return state.check;
    throw new Error(`unexpected API ${path}`);
  };
  const input = {
    api,
    repository: repo,
    eventName: "pull_request",
    event: { number: 30, pull_request: structuredClone(promotion), repository },
    checkout: {
      commit: merge,
      tree,
      workflowBlob: blobs[".github/workflows/ci.yml"],
      scriptBlob: blobs["scripts/ci/staging-qualification.mjs"],
      externalBlobs: {
        "semgrep.yml": blobs[".github/workflows/semgrep.yml"],
        "dependency-review.yml": blobs[".github/workflows/dependency-review.yml"],
      },
    },
    now,
    sleep: async () => {},
  };
  return { input, state, calls, head, merge, tree };
}

test("an identical promotion reuses only a successful native full-qualification receipt", async () => {
  const f = fixture();
  const result = await findStagingQualification(f.input);
  assert.equal(result.reuse, true);
  assert.equal(result.qualificationRun, 100);
  assert.equal(result.tree, f.tree);
  assert.equal(result.promotion, true);
});

test("an identical merged promotion can also avoid duplicate main-push CI", async () => {
  const f = fixture();
  f.input.eventName = "push";
  f.input.event = { ref: "refs/heads/main", after: f.merge, repository: f.state.repository };
  assert.equal((await findStagingQualification(f.input)).reuse, true);
});

const invalid = {
  "different tested merge tree": (f) => {
    f.state.commits[f.merge].commit.tree.sha = sha("0");
  },
  "staging head changed after the event": (f) => {
    f.state.promotion.head.sha = sha("0");
  },
  "fork source": (f) => {
    f.state.promotion.head.repo = { id: 10, full_name: "other/game" };
  },
  "failed prior run": (f) => {
    f.state.run.conclusion = "failure";
  },
  "stale prior run": (f) => {
    f.state.run.updated_at = "2026-10-12T00:00:00Z";
  },
  "wrong workflow id": (f) => {
    f.state.run.workflow_id = 51;
  },
  "wrong workflow path": (f) => {
    f.state.run.path = ".github/workflows/other.yml";
  },
  "wrong run source": (f) => {
    f.state.run.head_sha = sha("0");
  },
  "missing receipt": (f) => {
    f.state.jobs.jobs.pop();
    f.state.jobs.total_count = 1;
  },
  "missing native tree step": (f) => {
    f.state.jobs.jobs[1].steps = [];
  },
  "failed native tree step": (f) => {
    f.state.jobs.jobs[1].steps[0].conclusion = "failure";
  },
  "failed receipt": (f) => {
    f.state.jobs.jobs[1].conclusion = "failure";
  },
  "counterfeit check app": (f) => {
    f.state.check.app = { id: 1, slug: "other" };
  },
  "wrong native suite association": (f) => {
    f.state.check.check_suite.id = 201;
  },
  "wrong check head": (f) => {
    f.state.check.head_sha = sha("0");
  },
  "wrong run job URL": (f) => {
    f.state.check.details_url = `https://github.com/${repo}/actions/runs/101/job/300`;
  },
  "untrusted current workflow": (f) => {
    f.input.checkout.workflowBlob = sha("0");
  },
  "untrusted current proof script": (f) => {
    f.input.checkout.scriptBlob = sha("0");
  },
  "unmerged first promotion": (f) => {
    f.state.previous.merged_at = null;
  },
  "wrong first promotion target": (f) => {
    f.state.previous.base.ref = "main";
  },
  "different receipt tree": (f) => {
    f.state.jobs.jobs[1].steps[0].name = `qualified-development-staging-tree-${sha("0")}`;
  },
  "incomplete jobs response": (f) => {
    f.state.jobs.total_count = 101;
  },
};
for (const [name, mutate] of Object.entries(invalid))
  test(`${name} falls back to full checks`, async () => {
    const f = fixture();
    mutate(f);
    const result = await findStagingQualification(f.input);
    assert.equal(result.reuse, false);
    assert.equal(result.promotion, true);
  });

test("API failure falls back to full checks", async () => {
  const f = fixture();
  f.input.api = async () => {
    throw new Error("unavailable");
  };
  assert.deepEqual((await findStagingQualification(f.input)).reuse, false);
});

test("ordinary feature requests cannot reuse a promotion receipt", async () => {
  const f = fixture();
  f.input.event.pull_request.base.ref = "development";
  const result = await findStagingQualification(f.input);
  assert.equal(result.reuse, false);
  assert.equal(result.promotion, false);
  assert.equal(f.calls.length, 0);
});

for (const file of ["semgrep.yml", "dependency-review.yml"]) {
  for (const kind of [
    "failed",
    "missing",
    "stale",
    "wrong tree",
    "counterfeit app",
    "wrong workflow",
  ])
    test(`${file} ${kind} cannot reuse a prior red or missing security gate`, async () => {
      const f = fixture();
      const gate = f.state.security[file];
      if (kind === "failed") gate.run.conclusion = "failure";
      if (kind === "missing") {
        gate.jobs.jobs = [];
        gate.jobs.total_count = 0;
      }
      if (kind === "stale") gate.run.updated_at = "2026-10-12T00:00:00Z";
      if (kind === "wrong tree") gate.jobs.jobs[0].steps[0].name = `qualified-tree-${sha("0")}`;
      if (kind === "counterfeit app") gate.check.app = { id: 1, slug: "other" };
      if (kind === "wrong workflow") gate.run.workflow_id = 999;
      assert.equal((await findStagingQualification(f.input)).reuse, false);
    });
}

test("a newly required unsupported branch gate falls back to full checks", async () => {
  const f = fixture();
  f.state.rules[0].parameters.required_status_checks.push({ context: "new-security-gate" });
  assert.equal((await findStagingQualification(f.input)).reuse, false);
});

function frozenFixture() {
  const f = fixture();
  f.state.previous.head.ref = "release/frozen-snapshot";
  for (const run of [f.state.run, ...Object.values(f.state.security).map((gate) => gate.run)])
    run.head_branch = f.state.previous.head.ref;
  f.state.jobs.jobs[1].steps[0].name = `qualified-release/frozen-snapshot-staging-tree-${f.tree}`;
  return f;
}

test("a frozen protected-development ancestor can reuse exact native qualification", async () => {
  const f = frozenFixture();
  assert.equal((await findStagingQualification(f.input)).reuse, true);
  assert.ok(
    f.calls.includes(`compare/${f.state.previous.head.sha}...${f.state.development.commit.sha}`)
  );
});

const invalidFrozen = {
  "snapshot is ahead of development": (f) => {
    f.state.comparison.status = "behind";
  },
  "comparison status is unknown": (f) => {
    f.state.comparison.status = "unknown";
  },
  "snapshot is unrelated to protected development": (f) => {
    f.state.comparison.status = "diverged";
  },
  "snapshot only shares an older merge base": (f) => {
    f.state.comparison.merge_base_commit.sha = sha("0");
  },
  "comparison is for another source": (f) => {
    f.state.comparison.base_commit.sha = sha("0");
  },
  "development is unprotected": (f) => {
    f.state.development.protected = false;
  },
  "development identity is missing": (f) => {
    delete f.state.development.commit;
  },
  "development has no required verify": (f) => {
    f.state.rules = [];
  },
  "snapshot tree differs from candidate": (f) => {
    f.state.commits[f.state.previous.head.sha].commit.tree.sha = sha("0");
  },
  "run branch differs from prior PR": (f) => {
    f.state.run.head_branch = "development";
  },
  "security run branch differs from prior PR": (f) => {
    f.state.security["semgrep.yml"].run.head_branch = "development";
  },
  "receipt branch differs from prior PR": (f) => {
    f.state.jobs.jobs[1].steps[0].name = `qualified-development-staging-tree-${f.tree}`;
  },
  "snapshot comes from a fork": (f) => {
    f.state.previous.head.repo = { id: 10, full_name: "other/game" };
  },
};
for (const [name, mutate] of Object.entries(invalidFrozen))
  test(`${name} cannot reuse a frozen qualification`, async () => {
    const f = frozenFixture();
    mutate(f);
    assert.equal((await findStagingQualification(f.input)).reuse, false);
  });
for (const [name, mutate] of Object.entries(invalid))
  test(`frozen snapshot: ${name} still falls back`, async () => {
    const f = frozenFixture();
    mutate(f);
    assert.equal((await findStagingQualification(f.input)).reuse, false);
  });

test("a frozen snapshot at the current protected tip also qualifies", async () => {
  const f = frozenFixture();
  f.state.development.commit.sha = f.state.previous.head.sha;
  f.state.comparison.status = "identical";
  assert.equal((await findStagingQualification(f.input)).reuse, true);
});
test("a reused or content-only success is not a full snapshot qualification", async () => {
  const f = frozenFixture();
  f.state.jobs.jobs[1].steps[0].status = "completed";
  f.state.jobs.jobs[1].steps[0].conclusion = "skipped";
  assert.equal((await findStagingQualification(f.input)).reuse, false);
});
test("unavailable development ancestry fails closed", async () => {
  const f = frozenFixture(),
    api = f.input.api;
  f.input.api = async (path) => {
    if (path.startsWith("compare/")) throw new Error("unavailable");
    return api(path);
  };
  assert.equal((await findStagingQualification(f.input)).reuse, false);
});
for (const file of ["semgrep.yml", "dependency-review.yml"])
  for (const kind of ["failure", "cancelled", "timed_out"])
    test(`frozen snapshot cannot hide ${file} ${kind}`, async () => {
      const f = frozenFixture();
      f.state.security[file].run.conclusion = kind;
      assert.equal((await findStagingQualification(f.input)).reuse, false);
    });

function developmentFixture() {
  const devHead = sha("a"),
    merge = sha("b"),
    tree = sha("c"),
    trusted = sha("e");
  const repository = { id: 9, full_name: repo, default_branch: "development" };
  const side = (ref, commit) => ({ ref, sha: commit, repo: repository });
  const promotion = {
    number: 40,
    state: "open",
    head: side("development", devHead),
    base: side("staging", sha("f")),
    merge_commit_sha: merge,
  };
  const run = {
    id: 500,
    run_attempt: 1,
    workflow_id: 50,
    path: ".github/workflows/ci.yml",
    event: "push",
    head_branch: "development",
    head_sha: devHead,
    status: "completed",
    conclusion: "success",
    check_suite_id: 600,
    updated_at: "2026-10-14T11:00:00Z",
    repository,
    head_repository: repository,
  };
  const jobs = {
    total_count: 1,
    jobs: [
      {
        id: 700,
        name: "verify",
        status: "completed",
        conclusion: "success",
        check_run_url: `https://api.github.com/repos/${repo}/check-runs/700`,
        steps: [
          {
            name: `qualified-development-development-tree-${tree}`,
            status: "completed",
            conclusion: "success",
          },
        ],
      },
    ],
  };
  const check = {
    id: 700,
    name: "verify",
    head_sha: devHead,
    status: "completed",
    conclusion: "success",
    check_suite: { id: 600 },
    app: { id: 15368, slug: "github-actions" },
    details_url: `https://github.com/${repo}/actions/runs/500/job/700`,
  };
  const commits = Object.fromEntries(
    [devHead, merge, trusted].map((id) => [id, { sha: id, commit: { tree: { sha: tree } } }])
  );
  const blobs = {
    ".github/workflows/ci.yml": sha("1"),
    "scripts/ci/staging-qualification.mjs": sha("2"),
  };
  const state = {
    promotion,
    run,
    jobs,
    check,
    commits,
    blobs,
    repository,
    rules: [
      {
        type: "required_status_checks",
        parameters: {
          required_status_checks: ["verify", "custom-rules", "dependency-review"].map(
            (context) => ({ context })
          ),
        },
      },
    ],
  };
  const calls = [];
  const api = async (path) => {
    calls.push(path);
    if (path === "") return state.repository;
    if (path === "rules/branches/staging") return state.rules;
    if (path === "pulls/40") return state.promotion;
    if (path === "actions/workflows/ci.yml")
      return { id: 50, path: ".github/workflows/ci.yml", state: "active" };
    if (path.startsWith("contents/")) return { sha: state.blobs[path.slice(9).split("?ref=")[0]] };
    if (path === "commits/development") return { sha: trusted };
    if (path.startsWith("commits/")) return state.commits[path.slice(8)];
    if (path.startsWith("actions/workflows/ci.yml/runs?")) return { workflow_runs: [state.run] };
    if (path === "actions/runs/500/attempts/1/jobs?per_page=100") return state.jobs;
    if (path === "check-runs/700") return state.check;
    throw new Error(`unexpected API ${path}`);
  };
  const input = {
    api,
    repository: repo,
    eventName: "pull_request",
    event: { number: 40, pull_request: structuredClone(promotion), repository },
    checkout: {
      commit: merge,
      tree,
      workflowBlob: blobs[".github/workflows/ci.yml"],
      scriptBlob: blobs["scripts/ci/staging-qualification.mjs"],
    },
    now,
    sleep: async () => {},
  };
  return { input, state, calls, devHead, merge, tree };
}

test("a development promotion reuses development's own full push qualification", async () => {
  const f = developmentFixture();
  const result = await findDevelopmentQualification(f.input);
  assert.equal(result.reuse, true);
  assert.equal(result.qualificationRun, 500);
  assert.equal(result.tree, f.tree);
  assert.ok(
    f.calls.some((p) => p.includes("event=push&branch=development&head_sha=" + f.devHead)),
    "looks up the push run for the exact development commit"
  );
});

test("the staging finder ignores development promotions", async () => {
  const f = developmentFixture();
  assert.equal((await findStagingQualification(f.input)).promotion, false);
});

test("a direct development -> main promotion reuses development's own full push qualification", async () => {
  const f = developmentFixture();
  f.input.event.pull_request.base.ref = "main";
  f.state.promotion.base.ref = "main";
  const result = await findDevelopmentQualification(f.input);
  assert.equal(result.reuse, true);
  assert.equal(result.promotion, true);
});

const developmentInvalid = {
  "merge tree differs from development": (f) => {
    f.state.commits[f.merge].commit.tree.sha = sha("0");
  },
  "development moved after the event": (f) => {
    f.state.promotion.head.sha = sha("0");
  },
  "fork source": (f) => {
    f.state.promotion.head.repo = { id: 10, full_name: "other/game" };
  },
  "wrong base": (f) => {
    f.state.promotion.base.ref = "feature-target";
  },
  "failed push run": (f) => {
    f.state.run.conclusion = "failure";
  },
  "stale push run": (f) => {
    f.state.run.updated_at = "2026-10-12T00:00:00Z";
  },
  "pull request run instead of push": (f) => {
    f.state.run.event = "pull_request";
  },
  "run for another commit": (f) => {
    f.state.run.head_sha = sha("0");
  },
  "receipt for another tree": (f) => {
    f.state.jobs.jobs[0].steps[0].name = `qualified-development-development-tree-${sha("0")}`;
  },
  "content-only run without a receipt": (f) => {
    f.state.jobs.jobs[0].steps = [];
  },
  "receipt from a non-native check": (f) => {
    f.state.check.app = { id: 1, slug: "impostor" };
  },
  "check from another suite": (f) => {
    f.state.check.check_suite = { id: 601 };
  },
  "workflow changed on the promotion": (f) => {
    f.state.blobs[".github/workflows/ci.yml"] = sha("9");
  },
  "proof script changed on the promotion": (f) => {
    f.state.blobs["scripts/ci/staging-qualification.mjs"] = sha("9");
  },
  "extra required gate on staging": (f) => {
    f.state.rules[0].parameters.required_status_checks.push({ context: "e2e" });
  },
};
for (const [name, mutate] of Object.entries(developmentInvalid)) {
  test(`development promotion falls back to full checks: ${name}`, async () => {
    const f = developmentFixture();
    mutate(f);
    const result = await findDevelopmentQualification(f.input);
    assert.equal(result.reuse, false);
    assert.equal(result.promotion, true);
  });
}

test("development promotion falls back when the API fails", async () => {
  const f = developmentFixture();
  f.input.api = async () => {
    throw new Error("down");
  };
  assert.equal((await findDevelopmentQualification(f.input)).reuse, false);
});

test("feature pull requests are not development promotions", async () => {
  const f = developmentFixture();
  f.input.event.pull_request.head.ref = "feat/x";
  const result = await findDevelopmentQualification(f.input);
  assert.equal(result.reuse, false);
  assert.equal(result.promotion, false);
});

test("a promotion opened before GitHub indexes the previous merge still reuses", async () => {
  const f = fixture();
  const real = f.input.api;
  let lookups = 0;
  let sleeps = 0;
  f.input.sleep = async () => {
    sleeps++;
  };
  f.input.api = async (path) => {
    if (path === `commits/${f.head}/pulls?per_page=30` && ++lookups <= 2) return [];
    return real(path);
  };
  const result = await findStagingQualification(f.input);
  assert.equal(result.reuse, true);
  assert.equal(lookups, 3);
  assert.equal(sleeps, 2);
});

test("a promotion whose previous merge never indexes falls back after bounded retries", async () => {
  const f = fixture();
  const real = f.input.api;
  let lookups = 0;
  f.input.api = async (path) => {
    if (path === `commits/${f.head}/pulls?per_page=30`) {
      lookups++;
      return [];
    }
    return real(path);
  };
  const result = await findStagingQualification(f.input);
  assert.equal(result.reuse, false);
  assert.equal(result.promotion, true);
  assert.equal(lookups, 6);
});

// Drives the development finder with a push run that changes state per poll.
function waitingFixture(states, { waitUntil = now + 30 * 60 * 1000 } = {}) {
  const f = developmentFixture();
  let time = now;
  let polls = 0;
  const real = f.input.api;
  f.input.clock = () => time;
  f.input.waitUntil = waitUntil;
  f.input.sleep = async (ms) => {
    time += ms;
  };
  f.input.api = async (path) => {
    if (path.startsWith("actions/workflows/ci.yml/runs?")) {
      const next = states[Math.min(polls++, states.length - 1)];
      if (next === null) return { workflow_runs: [] };
      return {
        workflow_runs: [{ ...f.state.run, ...next, updated_at: new Date(time).toISOString() }],
      };
    }
    return real(path);
  };
  return { f, polls: () => polls };
}

test("a development promotion waits for the in-progress push run, then reuses it", async () => {
  const { f, polls } = waitingFixture([
    { status: "queued", conclusion: null },
    { status: "in_progress", conclusion: null },
    {},
  ]);
  const result = await findDevelopmentQualification(f.input);
  assert.equal(result.reuse, true);
  assert.equal(polls(), 3);
});

test("a development promotion waits for a push run that has not been created yet", async () => {
  const { f } = waitingFixture([null, null, {}]);
  assert.equal((await findDevelopmentQualification(f.input)).reuse, true);
});

const waitingInvalid = {
  "push run fails after waiting": [
    { status: "in_progress", conclusion: null },
    { conclusion: "failure" },
  ],
  "push run is cancelled after waiting": [
    { status: "in_progress", conclusion: null },
    { conclusion: "cancelled" },
  ],
  "push run never finishes before the deadline": [{ status: "in_progress", conclusion: null }],
  "push run never appears": [null],
};
for (const [name, states] of Object.entries(waitingInvalid)) {
  test(`development promotion falls back to full checks: ${name}`, async () => {
    const { f, polls } = waitingFixture(states);
    const result = await findDevelopmentQualification(f.input);
    assert.equal(result.reuse, false);
    assert.equal(result.promotion, true);
    assert.ok(polls() < 200, "the wait is bounded");
  });
}

test("without a wait budget a development promotion does not wait", async () => {
  const { f, polls } = waitingFixture([{ status: "in_progress", conclusion: null }, {}], {
    waitUntil: 0,
  });
  assert.equal((await findDevelopmentQualification(f.input)).reuse, false);
  assert.equal(polls(), 1);
});

function pushFixture() {
  const f = fixture();
  const pushed = sha("7"),
    parent = sha("8"),
    prHead = sha("a");
  const side = (ref, commit) => ({ ref, sha: commit, repo: f.state.repository });
  const pr = {
    number: 60,
    state: "closed",
    merged_at: "2026-10-14T11:30:00Z",
    head: side("feature-x", prHead),
    base: side("development", parent),
    merge_commit_sha: pushed,
  };
  const name = `qualified-feature-x-development-tree-${f.tree}`;
  f.state.run = { ...f.state.run, head_branch: "feature-x", head_sha: prHead };
  f.state.jobs.jobs[1].steps[0].name = name;
  f.state.check.head_sha = prHead;
  for (const gate of Object.values(f.state.security)) {
    gate.run = { ...gate.run, head_branch: "feature-x", head_sha: prHead };
    gate.check.head_sha = prHead;
  }
  const commit = { sha: pushed, parents: [{ sha: parent }], commit: { tree: { sha: f.tree } } };
  const base = f.input.api;
  const state = { ...f.state, pr, commit, pulls: [pr] };
  const calls = [];
  const api = async (path) => {
    calls.push(path);
    if (path === "rules/branches/development") return state.rules;
    if (path === `commits/${pushed}`) return state.commit;
    if (path === `commits/${pushed}/pulls?per_page=30`) return state.pulls;
    return base(path);
  };
  const input = {
    ...f.input,
    api,
    eventName: "push",
    event: { ref: "refs/heads/development", after: pushed, repository: state.repository },
    checkout: { ...f.input.checkout, commit: pushed },
  };
  return { input, state, calls, tree: f.tree, pushed };
}

test("a development push reuses the merged pull request's full qualification", async () => {
  const f = pushFixture();
  const result = await findPullRequestQualification(f.input);
  assert.equal(result.reuse, true);
  assert.equal(result.qualificationRun, 100);
  assert.equal(result.qualificationPr, 60);
  assert.equal(result.promotion, false);
});

test("a pull request run on a different tree is not reused", async () => {
  const f = pushFixture();
  f.state.jobs.jobs[1].steps[0].name = `qualified-feature-x-development-tree-${sha("5")}`;
  assert.equal((await findPullRequestQualification(f.input)).reuse, false);
});

test("a development push that is not a pull request merge is not reused", async () => {
  const f = pushFixture();
  f.state.pulls = [];
  assert.equal((await findPullRequestQualification(f.input)).reuse, false);
});

for (const [name, mutate] of [
  ["unmerged pull request", (f) => (f.state.pr.merged_at = null)],
  ["different merge commit", (f) => (f.state.pr.merge_commit_sha = sha("6"))],
  ["wrong base branch", (f) => (f.state.pr.base.ref = "staging")],
  ["fork head", (f) => (f.state.pr.head.repo = { id: 1, full_name: "fork/game" })],
  ["pushed tree differs", (f) => (f.state.commit.commit.tree.sha = sha("5"))],
  ["run failed", (f) => (f.state.run.conclusion = "failure")],
  ["run too old", (f) => (f.state.run.updated_at = "2026-10-10T10:00:00Z")],
  ["run for another head", (f) => (f.state.run.head_sha = sha("5"))],
  ["receipt not native", (f) => (f.state.check.app.id = 1)],
  ["custom-rules failed", (f) => (f.state.security["semgrep.yml"].run.conclusion = "failure")],
  [
    "dependency-review missing receipt",
    (f) => (f.state.security["dependency-review.yml"].jobs.jobs[0].steps = []),
  ],
  ["workflow edited in the merge", (f) => (f.state.blobs[".github/workflows/ci.yml"] = sha("5"))],
  [
    "helper edited in the merge",
    (f) => (f.state.blobs["scripts/ci/staging-qualification.mjs"] = sha("5")),
  ],
  [
    "extra required gate",
    (f) => f.state.rules[0].parameters.required_status_checks.push({ context: "other" }),
  ],
]) {
  test(`development push falls back to full checks: ${name}`, async () => {
    const f = pushFixture();
    mutate(f);
    assert.equal((await findPullRequestQualification(f.input)).reuse, false);
  });
}

test("a push other than development never reuses a pull request run", async () => {
  const f = pushFixture();
  f.input.event.ref = "refs/heads/main";
  assert.equal((await findPullRequestQualification(f.input)).reuse, false);
  const g = pushFixture();
  g.input.eventName = "pull_request";
  assert.equal((await findPullRequestQualification(g.input)).reuse, false);
});

test("a development push whose API calls fail falls back", async () => {
  const f = pushFixture();
  const api = f.input.api;
  f.input.api = async (path) => {
    if (path.startsWith("check-runs/")) throw new Error("unavailable");
    return api(path);
  };
  assert.equal((await findPullRequestQualification(f.input)).reuse, false);
});
