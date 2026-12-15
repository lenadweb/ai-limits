import { BaseProvider } from "@/providers/base.js";
import {
  ApiKeyOptions,
  ModelUsage,
  OllamaCreditsBalance,
  OllamaLegacyLimit,
  OllamaRawResponse,
  ProviderErrorCode,
  ProviderName,
  StandardUsageResult,
} from "@/types.js";

const ENDPOINT = "https://ollama.com/api/balance";
const REQUEST_TIMEOUT_MS = 5000;

function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, value));
}

function numberOrNull(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return value;
}

function formatAmount(value: number): string {
  return Number(value ?? 0).toFixed(4).replace(/\.?0+$/, "");
}

function resetTime(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function isCreditsBalance(included: OllamaRawResponse["included"] | undefined): included is OllamaCreditsBalance {
  return (
    !!included &&
    typeof (included as OllamaCreditsBalance).allowance_usd === "number" &&
    typeof (included as OllamaCreditsBalance).balance_usd === "number"
  );
}

function legacyBucket(limit: OllamaLegacyLimit | undefined, displayName: string): ModelUsage | null {
  const remaining = numberOrNull(limit?.remaining_percent);
  if (remaining === null) return null;
  return {
    usagePercent: clampPercent(Math.round(100 - remaining)),
    resetTime: resetTime(limit?.resets_at),
    displayName,
  };
}

/**
 * Normalizes `GET /api/balance` into the common usage shape.
 *
 * Ollama reports one of two included-balance shapes:
 * - Legacy plans: `session` and `weekly` limits with `remaining_percent` and `resets_at`.
 * - Credit plans: monthly included credits with `balance_usd`, `allowance_usd` and `period`.
 *
 * `purchased.balance_usd` is reported as an informational bucket in both shapes.
 */
export function mapOllamaUsage(
  raw: OllamaRawResponse,
  debug: (message: string) => void = () => {}
): StandardUsageResult {
  const perModel: Record<string, ModelUsage> = {};
  const included = raw?.included;

  if (included && "session" in included) {
    const session = legacyBucket(included.session, "Session");
    if (session) perModel.session = session;
    else debug("Ignoring legacy Ollama session limit without remaining_percent");
  }

  if (included && "weekly" in included) {
    const weekly = legacyBucket(included.weekly, "Week");
    if (weekly) perModel.weekly = weekly;
    else debug("Ignoring legacy Ollama weekly limit without remaining_percent");
  }

  if (isCreditsBalance(included)) {
    const allowance = numberOrNull(included.allowance_usd);
    const balance = numberOrNull(included.balance_usd);
    if (allowance !== null && balance !== null) {
      perModel.included = {
        usagePercent: allowance > 0 ? clampPercent(Math.round(((allowance - balance) / allowance) * 100)) : null,
        remainingAmount: balance,
        limitAmount: allowance,
        resetTime: resetTime(included.period?.until),
        displayName: "Included",
      };
    } else {
      debug("Ignoring Ollama included balance without numeric balance_usd and allowance_usd");
    }
  }

  const purchased = numberOrNull(raw?.purchased?.balance_usd);
  if (purchased !== null) {
    perModel.purchased_balance = {
      usagePercent: null,
      resetTime: null,
      displayName: `Purchased balance: $${formatAmount(purchased)}`,
    };
  }

  let worst: ModelUsage | null = null;
  for (const [key, usage] of Object.entries(perModel)) {
    if (key === "purchased_balance") continue;
    if (usage.usagePercent === null) continue;
    if (worst === null || usage.usagePercent > (worst.usagePercent ?? -1)) {
      worst = usage;
    }
  }

  return {
    provider: ProviderName.Ollama,
    overallUsagePercent: worst?.usagePercent ?? null,
    overallResetTime: worst?.resetTime ?? null,
    perModel,
  };
}

export class OllamaProvider extends BaseProvider {
  readonly name = ProviderName.Ollama;
  private readonly apiKey: string | null;
  private cache: { response: OllamaRawResponse; at: number } | null = null;

  constructor(options?: ApiKeyOptions) {
    super(options);
    this.apiKey = options?.apiKey || process.env.OLLAMA_API_KEY || null;
  }

  protected async loadUsage(): Promise<StandardUsageResult> {
    if (!this.apiKey) {
      this.debug("No API key configured, returning auth error");
      return this.errorResult("AUTH", "Auth Required");
    }

    try {
      const data = await this.loadData();
      const result = mapOllamaUsage(data, (message) => this.debug(message));
      if (Object.keys(result.perModel ?? {}).length === 0) {
        return this.errorResult("API", "No usage data");
      }
      this.debug(`Usage fetched: ${result.overallUsagePercent ?? "n/a"}% used`);
      return result;
    } catch (err) {
      return this.mapError(err);
    }
  }

  async fetchRawUsage(): Promise<OllamaRawResponse> {
    return this.load();
  }

  protected onClearCache(): void {
    this.cache = null;
  }

  /** Legacy plan session limit (5-hour window on plans that report it). */
  getSessionUsage(): Promise<ModelUsage | null> {
    return this.bucket("session");
  }

  /** Legacy plan weekly limit. */
  getWeeklyUsage(): Promise<ModelUsage | null> {
    return this.bucket("weekly");
  }

  /** Credit plan monthly included allowance. */
  getIncludedUsage(): Promise<ModelUsage | null> {
    return this.bucket("included");
  }

  /** Remaining unexpired purchased credits in USD. */
  async getPurchasedBalance(): Promise<number | null> {
    const data = await this.loadData();
    return numberOrNull(data?.purchased?.balance_usd);
  }

  private async loadData(): Promise<OllamaRawResponse> {
    return this.load();
  }

  private async load(): Promise<OllamaRawResponse> {
    const now = Date.now();
    if (this.cache && this.cacheTtlMs > 0 && now - this.cache.at < this.cacheTtlMs) {
      this.debug("Returning cached balance data");
      return this.cache.response;
    }

    if (!this.apiKey) {
      throw new Error("Authentication credentials missing");
    }

    this.debug("Fetching balance from Ollama Cloud API");
    const response = await this.requestBalance();
    this.cache = { response, at: now };
    return response;
  }

  private async requestBalance(): Promise<OllamaRawResponse> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    try {
      const response = await fetch(ENDPOINT, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          Accept: "application/json",
        },
        signal: controller.signal,
      });

      this.debug(`Response status ${response.status}`);

      if (!response.ok) {
        throw Object.assign(new Error(`Ollama API returned status ${response.status}`), {
          status: response.status,
        });
      }

      return (await response.json()) as OllamaRawResponse;
    } finally {
      clearTimeout(timeout);
    }
  }

  private mapError(err: unknown): StandardUsageResult {
    const status = (err as { status?: number })?.status;
    if (status) {
      this.logger.error(`[${this.name}] Request failed with status ${status}`);
      if (status === 401) return this.errorResult("AUTH", "Auth Required");
      if (status === 429) return this.errorResult(429, "Rate Limit");
      return this.errorResult(status, `Error ${status}`);
    }

    this.logger.error(`[${this.name}] Connection error: ${(err as Error)?.message || err}`);
    return this.errorResult("CONN", "Conn Error");
  }

  private errorResult(code: ProviderErrorCode, message: string): StandardUsageResult {
    return {
      provider: this.name,
      overallUsagePercent: null,
      overallResetTime: null,
      error: { code, message },
    };
  }
}
