import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, realpathSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeRabbitProvider, mapCodeRabbitUsage, ProviderName } from "../dist/index.js";

const USAGE_EVENT = {
  type: "status",
  phase: "usage",
  status: "partial",
  organization: "example-org",
  includedReviews: {
    state: "available",
    repository: "example/repository",
    fullCapacityInMs: 3429440,
    limit: 10,
    remaining: 7,
    rollingWindowMs: 3600000,
  },
  billingPeriod: {
    state: "available",
    scope: "user",
    usageBillingStatus: "active",
    user: "example-org",
    reviewsCount: 89,
    spendCents: 0,
    reviewSpendingCap: { scope: "subscription", limitCents: null, isActive: true },
    resetsAt: "2027-01-06T18:33:44.000Z",
  },
  reviewCredits: {
    prepaid: { state: "unavailable", reason: "lookup_failed" },
    legacyCli: { state: "unavailable", reason: "lookup_failed" },
  },
};

const silent = { log() {}, error() {} };
const posixOnly = { skip: process.platform === "win32" ? "fake coderabbit is a shell script" : false };

function fakeCoderabbit(script) {
  const dir = mkdtempSync(join(tmpdir(), "ai-limits-coderabbit-"));
  const bin = join(dir, "coderabbit");
  writeFileSync(bin, `#!/bin/sh\n${script}\n`);
  chmodSync(bin, 0o755);
  return bin;
}

function providerWith(binaryPath, repositoryPath) {
  return new CodeRabbitProvider({ binaryPath, repositoryPath, cacheTtlMs: 0 }).setLogger(silent);
}

test("mapCodeRabbitUsage maps included reviews and billing-period stats", () => {
  const now = Date.parse("2026-12-15T18:00:00.000Z");
  const result = mapCodeRabbitUsage(USAGE_EVENT, now);
  const expectedReset = new Date(now + 3429440).toISOString();

  assert.equal(result.provider, ProviderName.CodeRabbit);
  assert.equal(result.overallUsagePercent, 30);
  assert.equal(result.overallResetTime, expectedReset);
  assert.deepEqual(result.perModel.included_reviews, {
    usagePercent: 30,
    remainingAmount: 7,
    limitAmount: 10,
    windowSeconds: 3600,
    resetTime: expectedReset,
    displayName: "Hourly reviews",
  });
  assert.deepEqual(result.perModel.period_reviews, {
    usagePercent: null,
    resetTime: null,
    displayName: "Period reviews: 89",
  });
  assert.deepEqual(result.perModel.spend, {
    usagePercent: null,
    resetTime: null,
    displayName: "Spend: $0.00",
  });
});

test("mapCodeRabbitUsage clamps usage and omits the reset time when the allowance is full", () => {
  const full = mapCodeRabbitUsage({
    phase: "usage",
    includedReviews: { state: "available", limit: 10, remaining: 10, fullCapacityInMs: 0, rollingWindowMs: 3600000 },
  });
  assert.equal(full.overallUsagePercent, 0);
  assert.equal(full.overallResetTime, null);
  assert.equal(full.perModel.included_reviews.resetTime, null);

  const exhausted = mapCodeRabbitUsage({
    phase: "usage",
    includedReviews: { state: "available", limit: 10, remaining: 0, fullCapacityInMs: 5000 },
  });
  assert.equal(exhausted.overallUsagePercent, 100);
  assert.ok(exhausted.overallResetTime);

  const over = mapCodeRabbitUsage({
    phase: "usage",
    includedReviews: { state: "available", limit: 10, remaining: -3 },
  });
  assert.equal(over.overallUsagePercent, 100);

  const spare = mapCodeRabbitUsage({
    phase: "usage",
    includedReviews: { state: "available", limit: 10, remaining: 15 },
  });
  assert.equal(spare.overallUsagePercent, 0);
});

test("mapCodeRabbitUsage keeps billing stats when included reviews are unavailable", () => {
  const messages = [];
  const result = mapCodeRabbitUsage(
    {
      phase: "usage",
      includedReviews: { state: "unavailable", reason: "not_git_repository" },
      billingPeriod: { state: "available", reviewsCount: 12, spendCents: 1234 },
    },
    Date.now(),
    (message) => messages.push(message)
  );

  assert.equal(result.overallUsagePercent, null);
  assert.equal(result.overallResetTime, null);
  assert.deepEqual(Object.keys(result.perModel), ["period_reviews", "spend"]);
  assert.equal(result.perModel.spend.displayName, "Spend: $12.34");
  assert.equal(messages.length, 1);
  assert.match(messages[0], /not_git_repository/);
});

test("mapCodeRabbitUsage ignores malformed sections without inventing a percent", () => {
  const messages = [];
  const result = mapCodeRabbitUsage(
    {
      phase: "usage",
      includedReviews: { state: "available", limit: 0, remaining: 5 },
      billingPeriod: { state: "unavailable", reason: "lookup_failed" },
    },
    Date.now(),
    (message) => messages.push(message)
  );

  assert.equal(result.overallUsagePercent, null);
  assert.deepEqual(result.perModel, {});
  assert.equal(messages.length, 2);
});

test("CodeRabbitProvider runs coderabbit usage --agent in the configured repository", posixOnly, async () => {
  const repo = mkdtempSync(join(tmpdir(), "ai-limits-repo-"));
  const record = join(mkdtempSync(join(tmpdir(), "ai-limits-record-")), "record.txt");
  const bin = fakeCoderabbit(
    `echo "args=$*" > "${record}"
echo "env=$CODERABBIT_CLI_DISABLE_AUTO_UPDATE|$NO_COLOR" >> "${record}"
pwd -P >> "${record}"
cat <<'JSON'
${JSON.stringify(USAGE_EVENT)}
JSON`
  );

  const provider = providerWith(bin, repo);
  const usage = await provider.fetchUsage();

  assert.equal(usage.error, undefined);
  assert.equal(usage.overallUsagePercent, 30);
  assert.equal(usage.perModel.included_reviews.remainingAmount, 7);
  assert.equal((await provider.getIncludedReviews()).usagePercent, 30);
  assert.equal((await provider.getPeriodReviews()).displayName, "Period reviews: 89");
  assert.equal((await provider.getSpend()).displayName, "Spend: $0.00");
  assert.deepEqual(await provider.fetchRawUsage(), USAGE_EVENT);

  const lines = readFileSync(record, "utf8").trim().split("\n");
  assert.equal(lines[0], "args=usage --agent");
  assert.equal(lines[1], "env=true|1");
  assert.equal(lines[2], realpathSync(repo));
});

test("CodeRabbitProvider returns billing data when the directory is not a git repository", posixOnly, async () => {
  const bin = fakeCoderabbit(`cat <<'JSON'
${JSON.stringify({
  type: "status",
  phase: "usage",
  includedReviews: { state: "unavailable", reason: "not_git_repository" },
  billingPeriod: { state: "available", reviewsCount: 89, spendCents: 0 },
})}
JSON`);
  const usage = await providerWith(bin, tmpdir()).fetchUsage();

  assert.equal(usage.error, undefined);
  assert.equal(usage.overallUsagePercent, null);
  assert.equal(usage.perModel.period_reviews.displayName, "Period reviews: 89");
  assert.equal(usage.perModel.included_reviews, undefined);
});

test("CodeRabbitProvider reports a missing CLI as an auth error", async () => {
  const provider = providerWith(join(tmpdir(), "ai-limits-missing", "coderabbit"));

  const usage = await provider.fetchUsage();
  assert.deepEqual(usage.error, { code: "AUTH", message: "coderabbit Not Found" });
  assert.equal(usage.overallUsagePercent, null);
  await assert.rejects(provider.fetchRawUsage(), /coderabbit CLI not found/);
});

test("CodeRabbitProvider reports authentication failures", posixOnly, async () => {
  const agent = fakeCoderabbit(
    `echo '{"type":"action_required","phase":"usage","action":"authenticate","message":"Authentication required to fetch usage.","command":"coderabbit auth login --agent"}'
exit 1`
  );
  assert.deepEqual((await providerWith(agent).fetchUsage()).error, { code: "AUTH", message: "Auth Required" });

  const plain = fakeCoderabbit(`echo "Not logged in. Run: coderabbit auth login" >&2\nexit 1`);
  assert.deepEqual((await providerWith(plain).fetchUsage()).error, { code: "AUTH", message: "Auth Required" });
});

test("CodeRabbitProvider reports failed runs and unparseable output as API errors", posixOnly, async () => {
  const failing = fakeCoderabbit(`echo "boom" >&2\nexit 1`);
  assert.deepEqual((await providerWith(failing).fetchUsage()).error, { code: "API", message: "API Error" });

  const empty = fakeCoderabbit(`echo "Warning: diagnostic logging unavailable" >&2`);
  assert.deepEqual((await providerWith(empty).fetchUsage()).error, { code: "API", message: "API Error" });

  const badRecord = fakeCoderabbit(
    `echo '{"type":"status","phase":"usage","includedReviews":{"state":"available","limit":10,"remaining":10},"billingPeriod":{"state":"unavailable","reason":"x"}}'`
  );
  const ok = await providerWith(badRecord).fetchUsage();
  assert.equal(ok.error, undefined);
  assert.equal(ok.overallUsagePercent, 0);
});

test("CodeRabbitProvider reports a missing repository path", posixOnly, async () => {
  const bin = fakeCoderabbit(`echo should-not-run`);
  const provider = providerWith(bin, join(tmpdir(), "ai-limits-missing-repo"));
  const usage = await provider.fetchUsage();
  assert.deepEqual(usage.error, { code: "API", message: "API Error" });
  await assert.rejects(provider.fetchRawUsage(), /Repository path not found/);
});
