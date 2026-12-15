import { test } from "node:test";
import assert from "node:assert/strict";
import { mapOllamaUsage, OllamaProvider, ProviderName } from "../dist/index.js";

const silent = { log() {}, error() {} };

function provider(options = {}) {
  return new OllamaProvider({ cacheTtlMs: 0, ...options }).setLogger(silent);
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function withFetch(impl, fn) {
  const original = globalThis.fetch;
  globalThis.fetch = impl;
  try {
    return await fn();
  } finally {
    globalThis.fetch = original;
  }
}

async function withoutApiKey(fn) {
  const original = process.env.OLLAMA_API_KEY;
  delete process.env.OLLAMA_API_KEY;
  try {
    return await fn();
  } finally {
    if (original === undefined) delete process.env.OLLAMA_API_KEY;
    else process.env.OLLAMA_API_KEY = original;
  }
}

test("mapOllamaUsage maps legacy session and weekly limits", () => {
  const result = mapOllamaUsage({
    included: {
      session: { remaining_percent: 99.73, resets_at: "2026-12-15T22:00:00Z" },
      weekly: { remaining_percent: 74.4, resets_at: "2026-12-21T00:00:00Z" },
    },
    purchased: { balance_usd: 0 },
  });

  assert.equal(result.provider, ProviderName.Ollama);
  assert.equal(result.overallUsagePercent, 26);
  assert.equal(result.overallResetTime, "2026-12-21T00:00:00Z");
  assert.deepEqual(result.perModel.session, {
    usagePercent: 0,
    resetTime: "2026-12-15T22:00:00Z",
    displayName: "Session",
  });
  assert.deepEqual(result.perModel.weekly, {
    usagePercent: 26,
    resetTime: "2026-12-21T00:00:00Z",
    displayName: "Week",
  });
  assert.deepEqual(result.perModel.purchased_balance, {
    usagePercent: null,
    resetTime: null,
    displayName: "Purchased balance: $0",
  });
});

test("mapOllamaUsage maps credit plan balances to an included percentage", () => {
  const result = mapOllamaUsage({
    included: {
      balance_usd: 25,
      allowance_usd: 100,
      period: { from: "2026-09-15T09:30:00Z", until: "2026-10-15T09:30:00Z" },
    },
    purchased: { balance_usd: 12.5 },
  });

  assert.equal(result.overallUsagePercent, 75);
  assert.equal(result.overallResetTime, "2026-10-15T09:30:00Z");
  assert.deepEqual(result.perModel.included, {
    usagePercent: 75,
    remainingAmount: 25,
    limitAmount: 100,
    resetTime: "2026-10-15T09:30:00Z",
    displayName: "Included",
  });
  assert.equal(result.perModel.purchased_balance.displayName, "Purchased balance: $12.5");
  assert.equal(result.perModel.session, undefined);
  assert.equal(result.perModel.weekly, undefined);
});

test("mapOllamaUsage clamps exhausted and overdrawn allowances", () => {
  const exhausted = mapOllamaUsage({
    included: {
      balance_usd: 0,
      allowance_usd: 60,
      period: { from: "2026-11-01T00:00:00Z", until: "2026-12-01T00:00:00Z" },
    },
    purchased: { balance_usd: 0 },
  });
  assert.equal(exhausted.overallUsagePercent, 100);
  assert.equal(exhausted.perModel.included.usagePercent, 100);

  const overdrawn = mapOllamaUsage({
    included: {
      balance_usd: -5,
      allowance_usd: 60,
      period: { from: "2026-11-01T00:00:00Z", until: "2026-12-01T00:00:00Z" },
    },
    purchased: { balance_usd: 0 },
  });
  assert.equal(overdrawn.perModel.included.usagePercent, 100);

  const full = mapOllamaUsage({
    included: {
      session: { remaining_percent: 0, resets_at: "2026-12-15T22:00:00Z" },
      weekly: { remaining_percent: 0, resets_at: "2026-12-21T00:00:00Z" },
    },
    purchased: { balance_usd: 0 },
  });
  assert.equal(full.overallUsagePercent, 100);
});

test("mapOllamaUsage ignores malformed limits without inventing a percent", () => {
  const messages = [];
  const result = mapOllamaUsage(
    {
      included: {
        session: { remaining_percent: "nope", resets_at: "2026-12-15T22:00:00Z" },
        weekly: { remaining_percent: 50, resets_at: "2026-12-21T00:00:00Z" },
      },
      purchased: {},
    },
    (message) => messages.push(message)
  );

  assert.equal(result.overallUsagePercent, 50);
  assert.deepEqual(Object.keys(result.perModel), ["weekly"]);
  assert.equal(messages.length, 1);

  const zeroAllowance = mapOllamaUsage({
    included: {
      balance_usd: 0,
      allowance_usd: 0,
      period: { from: "2026-11-01T00:00:00Z", until: "2026-12-01T00:00:00Z" },
    },
    purchased: { balance_usd: 0 },
  });
  assert.equal(zeroAllowance.overallUsagePercent, null);
  assert.equal(zeroAllowance.perModel.included.usagePercent, null);
  assert.equal(zeroAllowance.perModel.included.limitAmount, 0);
});

test("OllamaProvider reports auth when no API key is configured", async () => {
  await withoutApiKey(async () => {
    const usage = await provider({ apiKey: "" }).fetchUsage();
    assert.deepEqual(usage.error, { code: "AUTH", message: "Auth Required" });
    assert.equal(usage.overallUsagePercent, null);
    await assert.rejects(
      provider({ apiKey: "" }).fetchRawUsage(),
      /Authentication credentials missing/
    );
  });
});

test("OllamaProvider reads legacy balance over the API and caches it", async () => {
  const requests = [];
  await withFetch(
    async (url, init) => {
      requests.push({ url: String(url), authorization: init?.headers?.Authorization });
      return jsonResponse({
        included: {
          session: { remaining_percent: 60, resets_at: "2026-12-15T22:00:00Z" },
          weekly: { remaining_percent: 80, resets_at: "2026-12-21T00:00:00Z" },
        },
        purchased: { balance_usd: 2.5 },
      });
    },
    async () => {
      const p = provider({ apiKey: "ollama_test", cacheTtlMs: 30_000 });
      const usage = await p.fetchUsage();

      assert.equal(usage.error, undefined);
      assert.equal(usage.overallUsagePercent, 40);
      assert.equal(usage.overallResetTime, "2026-12-15T22:00:00Z");
      assert.equal(usage.perModel.session.usagePercent, 40);
      assert.equal(usage.perModel.weekly.usagePercent, 20);
      assert.equal(usage.perModel.purchased_balance.displayName, "Purchased balance: $2.5");

      assert.equal((await p.getSessionUsage()).usagePercent, 40);
      assert.equal((await p.getWeeklyUsage()).usagePercent, 20);
      assert.equal(await p.getIncludedUsage(), null);
      assert.equal(await p.getPurchasedBalance(), 2.5);

      const raw = await p.fetchRawUsage();
      assert.equal(raw.included.session.remaining_percent, 60);
      assert.equal(requests.length, 1);
      assert.equal(requests[0].url, "https://ollama.com/api/balance");
      assert.equal(requests[0].authorization, "Bearer ollama_test");

      p.clearCache();
      await p.fetchUsage();
      assert.equal(requests.length, 2);
    }
  );
});

test("OllamaProvider reads credit plan balances over the API", async () => {
  await withFetch(
    async () =>
      jsonResponse({
        included: {
          balance_usd: 12.5,
          allowance_usd: 50,
          period: { from: "2026-11-15T00:00:00Z", until: "2026-12-15T00:00:00Z" },
        },
        purchased: { balance_usd: 7.5 },
      }),
    async () => {
      const p = provider({ apiKey: "ollama_test" });
      const usage = await p.fetchUsage();

      assert.equal(usage.error, undefined);
      assert.equal(usage.overallUsagePercent, 75);
      assert.equal(usage.overallResetTime, "2026-12-15T00:00:00Z");
      assert.equal(usage.perModel.included.usagePercent, 75);
      assert.equal(usage.perModel.included.remainingAmount, 12.5);
      assert.equal(usage.perModel.included.limitAmount, 50);
      assert.equal(await p.getPurchasedBalance(), 7.5);
    }
  );
});

test("OllamaProvider maps HTTP and connection failures", async () => {
  for (const [status, expected] of [
    [401, { code: "AUTH", message: "Auth Required" }],
    [429, { code: 429, message: "Rate Limit" }],
    [503, { code: 503, message: "Error 503" }],
  ]) {
    await withFetch(
      async () => jsonResponse({ error: "boom" }, status),
      async () => {
        const usage = await provider({ apiKey: "ollama_test" }).fetchUsage();
        assert.deepEqual(usage.error, expected);
      }
    );
  }

  await withFetch(
    async () => {
      throw new Error("network down");
    },
    async () => {
      const usage = await provider({ apiKey: "ollama_test" }).fetchUsage();
      assert.deepEqual(usage.error, { code: "CONN", message: "Conn Error" });
    }
  );

  await withFetch(
    async () => jsonResponse({}),
    async () => {
      const usage = await provider({ apiKey: "ollama_test" }).fetchUsage();
      assert.deepEqual(usage.error, { code: "API", message: "No usage data" });
    }
  );
});
