import { execFile } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { promisify } from "util";
import { BaseProvider } from "@/providers/base.js";
import {
  CodeRabbitOptions,
  CodeRabbitRawResponse,
  ModelUsage,
  ProviderError,
  ProviderName,
  StandardUsageResult,
} from "@/types.js";

const execFileAsync = promisify(execFile);

const CODERABBIT_BINARY = os.platform() === "win32" ? "coderabbit.exe" : "coderabbit";
const CODERABBIT_USAGE_ARGS = ["usage", "--agent"];
const CODERABBIT_TIMEOUT_MS = 15000;
/**
 * Read-only usage polls must not trigger the CLI's background auto-updater, and
 * the agent output is parsed by line, so disable color codes as well.
 */
const CODERABBIT_ENV = {
  CODERABBIT_CLI_DISABLE_AUTO_UPDATE: "true",
  NO_COLOR: "1",
};

type CodeRabbitFailure = "missing" | "auth" | "timeout" | "failed";

type CodeRabbitResult =
  | { event: CodeRabbitRawResponse }
  | { error: CodeRabbitFailure; detail: string };

const CODERABBIT_ERRORS: Record<CodeRabbitFailure, ProviderError> = {
  missing: { code: "AUTH", message: "coderabbit Not Found" },
  auth: { code: "AUTH", message: "Auth Required" },
  timeout: { code: "CONN", message: "Timeout" },
  failed: { code: "API", message: "API Error" },
};

function numberOrNull(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return value;
}

function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, value));
}

function looksUnauthenticated(text: string): boolean {
  const lower = text.toLowerCase();
  return [
    "not logged in",
    "authentication required",
    "coderabbit auth login",
    "please log in",
    "unauthenticated",
  ].some((marker) => lower.includes(marker));
}

function parseCodeRabbitOutput(stdout: string): CodeRabbitResult {
  const events: CodeRabbitRawResponse[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    try {
      events.push(JSON.parse(trimmed) as CodeRabbitRawResponse);
    } catch {
      return { error: "failed", detail: "coderabbit returned invalid JSON output" };
    }
  }

  const usage =
    events.find((event) => event.phase === "usage" && event.type === "status") ??
    events.find((event) => event.phase === "usage");
  if (!usage) {
    return { error: "failed", detail: "coderabbit output has no usage event" };
  }
  if (usage.type === "action_required" || usage.action === "authenticate") {
    return { error: "auth", detail: usage.message || "Authentication required" };
  }
  return { event: usage };
}

/**
 * Normalizes the NDJSON event printed by `coderabbit usage --agent`.
 *
 * The rolling included-review allowance is repository-scoped and becomes the
 * overall quota gauge. Billing-period review count and spend are informational
 * buckets because they have no documented quota denominator.
 */
export function mapCodeRabbitUsage(
  event: CodeRabbitRawResponse,
  now: number = Date.now(),
  debug: (message: string) => void = () => {}
): StandardUsageResult {
  const perModel: Record<string, ModelUsage> = {};
  let worst: ModelUsage | null = null;

  const included = event?.includedReviews;
  if (included?.state === "available") {
    const limit = numberOrNull(included.limit);
    const remaining = numberOrNull(included.remaining);
    if (limit !== null && remaining !== null && limit > 0) {
      const used = Math.max(0, limit - remaining);
      const rollingWindowMs = numberOrNull(included.rollingWindowMs);
      const fullCapacityInMs = numberOrNull(included.fullCapacityInMs);
      const usage: ModelUsage = {
        usagePercent: clampPercent(Math.round((used / limit) * 100)),
        remainingAmount: remaining,
        limitAmount: limit,
        windowSeconds: rollingWindowMs !== null && rollingWindowMs > 0 ? Math.round(rollingWindowMs / 1000) : undefined,
        resetTime:
          fullCapacityInMs !== null && fullCapacityInMs > 0
            ? new Date(now + fullCapacityInMs).toISOString()
            : null,
        displayName: "Hourly reviews",
      };
      perModel.included_reviews = usage;
      worst = usage;
    } else {
      debug("Ignoring CodeRabbit included reviews without a usable limit");
    }
  } else if (included) {
    debug(`CodeRabbit included reviews unavailable: ${included.reason || "unknown"}`);
  }

  const billing = event?.billingPeriod;
  if (billing?.state === "available") {
    const reviewsCount = numberOrNull(billing.reviewsCount);
    if (reviewsCount !== null) {
      perModel.period_reviews = {
        usagePercent: null,
        resetTime: null,
        displayName: `Period reviews: ${reviewsCount}`,
      };
    }
    const spendCents = numberOrNull(billing.spendCents);
    if (spendCents !== null) {
      perModel.spend = {
        usagePercent: null,
        resetTime: null,
        displayName: `Spend: $${(spendCents / 100).toFixed(2)}`,
      };
    }
  } else if (billing) {
    debug(`CodeRabbit billing period unavailable: ${billing.reason || "unknown"}`);
  }

  return {
    provider: ProviderName.CodeRabbit,
    overallUsagePercent: worst?.usagePercent ?? null,
    overallResetTime: worst?.resetTime ?? null,
    perModel,
  };
}

export class CodeRabbitProvider extends BaseProvider {
  readonly name = ProviderName.CodeRabbit;
  private readonly binaryPath: string | undefined;
  private readonly repositoryPath: string | undefined;

  constructor(options?: CodeRabbitOptions) {
    super(options);
    this.binaryPath = options?.binaryPath || process.env.CODERABBIT_CLI_PATH || undefined;
    this.repositoryPath = options?.repositoryPath || undefined;
  }

  protected async loadUsage(): Promise<StandardUsageResult> {
    this.debug(
      this.repositoryPath
        ? `Fetching usage from coderabbit CLI in ${this.repositoryPath}`
        : "Fetching usage from coderabbit CLI"
    );
    const result = await this.runCodeRabbit();
    if ("error" in result) {
      if (result.error === "missing") {
        this.debug(`${result.detail}, returning auth error`);
      } else {
        this.logger.error(`[${this.name}] Fetch failed: ${result.detail}`);
      }
      return {
        provider: this.name,
        overallUsagePercent: null,
        overallResetTime: null,
        error: CODERABBIT_ERRORS[result.error],
      };
    }

    const usage = mapCodeRabbitUsage(result.event, Date.now(), (message) => this.debug(message));
    if (Object.keys(usage.perModel ?? {}).length === 0) {
      return {
        provider: this.name,
        overallUsagePercent: null,
        overallResetTime: null,
        error: { code: "API", message: "No usage data" },
      };
    }
    this.debug(`Usage fetched: ${usage.overallUsagePercent ?? "n/a"}% used`);
    return usage;
  }

  async fetchRawUsage(): Promise<CodeRabbitRawResponse> {
    const result = await this.runCodeRabbit();
    if ("error" in result) {
      throw new Error(result.detail);
    }
    return result.event;
  }

  /** Rolling hourly included-review allowance for the configured repository. */
  getIncludedReviews(): Promise<ModelUsage | null> {
    return this.bucket("included_reviews");
  }

  /** Informational report of reviews used in the current billing period. */
  getPeriodReviews(): Promise<ModelUsage | null> {
    return this.bucket("period_reviews");
  }

  /** Informational report of spend in the current billing period. */
  getSpend(): Promise<ModelUsage | null> {
    return this.bucket("spend");
  }

  private candidates(): string[] {
    if (this.binaryPath) return [this.binaryPath];
    const binaries = [CODERABBIT_BINARY, path.join(os.homedir(), ".local", "bin", CODERABBIT_BINARY)];
    if (os.platform() !== "win32") {
      binaries.push("/opt/homebrew/bin/coderabbit", "/usr/local/bin/coderabbit");
    }
    return binaries;
  }

  private async runCodeRabbit(): Promise<CodeRabbitResult> {
    if (this.repositoryPath && !fs.existsSync(this.repositoryPath)) {
      return { error: "failed", detail: `Repository path not found: ${this.repositoryPath}` };
    }

    for (const binary of this.candidates()) {
      let stdout: string;
      try {
        ({ stdout } = await execFileAsync(binary, CODERABBIT_USAGE_ARGS, {
          timeout: CODERABBIT_TIMEOUT_MS,
          windowsHide: true,
          maxBuffer: 256 * 1024,
          cwd: this.repositoryPath,
          env: { ...process.env, ...CODERABBIT_ENV },
        }));
      } catch (err: any) {
        if (err?.code === "ENOENT") {
          this.debug(`coderabbit not found at ${binary}`);
          continue;
        }
        if (err?.killed) {
          return { error: "timeout", detail: `coderabbit timed out after ${CODERABBIT_TIMEOUT_MS}ms` };
        }
        const stdoutText = typeof err?.stdout === "string" ? err.stdout.trim() : "";
        const stderr = typeof err?.stderr === "string" ? err.stderr.trim() : "";
        if (looksUnauthenticated(`${stdoutText}\n${stderr}`)) {
          return { error: "auth", detail: stderr || stdoutText || "Authentication required" };
        }
        const parsed = parseCodeRabbitOutput(stdoutText);
        if ("error" in parsed && parsed.error === "auth") {
          return parsed;
        }
        return { error: "failed", detail: stderr || stdoutText || err?.message || String(err) };
      }
      return parseCodeRabbitOutput(stdout);
    }
    return { error: "missing", detail: "coderabbit CLI not found" };
  }
}
