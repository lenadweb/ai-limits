export enum ProviderName {
  Antigravity = "antigravity",
  Claude = "claude",
  ChatGpt = "chatgpt",
  CodeRabbit = "coderabbit",
  Gemini = "gemini",
  MiniMax = "minimax",
  Ollama = "ollama",
  OpenCode = "opencode",
  OpenRouter = "openrouter",
}

export type ResetInterval = "daily" | "weekly" | "monthly";

export type ProviderErrorCode = "AUTH" | "API" | "CONN" | number;

export interface ProviderError {
  code: ProviderErrorCode;
  message: string;
}

export interface UsageScope {
  model?: string;
  modelId?: string;
  surface?: string;
}

export interface ModelUsage {
  usagePercent: number | null;
  remainingAmount?: number;
  limitAmount?: number;
  windowSeconds?: number;
  resetAfterSeconds?: number;
  resetTime?: string | null;
  displayName?: string;
  scope?: UsageScope;
}

export interface CreditUsage {
  hasCredits: boolean;
  unlimited: boolean;
  overageLimitReached: boolean;
  balance: string | null;
  approxLocalMessages: number[] | null;
  approxCloudMessages: number[] | null;
}

export interface RateLimitResetCredits {
  availableCount: number;
  applicableAvailableCount: number;
}

export interface StandardUsageResult {
  provider: ProviderName;
  overallUsagePercent: number | null;
  overallResetTime: string | null;
  perModel?: Record<string, ModelUsage>;
  credits?: CreditUsage;
  rateLimitResetCredits?: RateLimitResetCredits;
  error?: ProviderError;
}

export interface UsageSummary {
  provider: ProviderName;
  overallUsagePercent: number | null;
  overallResetTime: string | null;
  isExhausted: boolean;
  isRateLimited: boolean;
  needsAuthentication: boolean;
  formattedText: string;
}

export type LogFunction = (message: string) => void;

export interface Logger {
  log: LogFunction;
  error: LogFunction;
}

export type LoggerOption = LogFunction | Logger;

export interface CacheOptions {
  /** Internal usage cache TTL in milliseconds. Defaults to 30000. Set to 0 to disable caching. */
  cacheTtlMs?: number;
}

export interface ApiKeyOptions extends CacheOptions {
  apiKey?: string;
}

export interface AntigravityOptions extends CacheOptions {
  tokenPath?: string;
  clientId?: string;
  clientSecret?: string;
  /** Path to the `agy` CLI. Defaults to `AGY_BIN`, then `agy` on `PATH`, then `~/.local/bin/agy`. */
  binaryPath?: string;
}

export interface ClaudeOptions extends CacheOptions {
  credentialsPath?: string;
  useKeychain?: boolean;
  /** Refresh the OAuth token via the refresh token when it expires and write it back to the credential store. Defaults to true. */
  autoRefresh?: boolean;
}

export interface ChatGptOptions extends CacheOptions {
  authPath?: string;
}

export interface CodeRabbitOptions extends CacheOptions {
  /** Path to the `coderabbit` CLI. Defaults to `CODERABBIT_CLI_PATH`, then `coderabbit` on PATH, then common install locations. */
  binaryPath?: string;
  /** Git repository directory to run `coderabbit usage` in. Included-review availability is reported for that repository. Defaults to the current working directory. */
  repositoryPath?: string;
}

export interface GeminiOptions extends CacheOptions {
  credentialsPath?: string;
  projectId?: string;
  clientId?: string;
  clientSecret?: string;
}

export interface OpenCodeOptions extends ApiKeyOptions {
  /** Optional workspace ID (`wrk_...`) sent as the OpenCode workspace header. Usually unnecessary with an API key. */
  workspaceId?: string;
}

export interface LimitsClientOptions {
  logger?: LoggerOption;
  /** Default usage cache TTL (ms) applied to every provider. Per-provider `cacheTtlMs` overrides it. Set to 0 to disable. */
  cacheTtlMs?: number;
  antigravity?: AntigravityOptions;
  claude?: ClaudeOptions;
  chatgpt?: ChatGptOptions;
  coderabbit?: CodeRabbitOptions;
  gemini?: GeminiOptions;
  minimax?: ApiKeyOptions;
  ollama?: ApiKeyOptions;
  opencode?: OpenCodeOptions;
  openrouter?: ApiKeyOptions;
}

export interface AntigravityRawBucket {
  id?: string;
  name?: string;
  description?: string;
  window?: "weekly" | (string & {});
  remaining_fraction?: number;
  reset_time?: string;
}

export interface AntigravityRawGroup {
  name?: string;
  description?: string;
  buckets?: AntigravityRawBucket[];
}

/** The `command.data` payload of `agy --print /usage --output-format json`. */
export interface AntigravityRawResponse {
  description?: string;
  groups?: AntigravityRawGroup[];
}

export type ClaudeLimitKind = "session" | "weekly_all" | "weekly_scoped";

export interface ClaudeRawLimitScope {
  model?: { id?: string | null; display_name?: string | null } | null;
  surface?: string | null;
}

export interface ClaudeRawLimit {
  kind?: ClaudeLimitKind | (string & {});
  group?: string | null;
  percent?: number | null;
  severity?: string | null;
  resets_at?: string | null;
  scope?: ClaudeRawLimitScope | null;
  is_active?: boolean;
}

export interface ClaudeRawResponse {
  five_hour?: {
    utilization: number;
    resets_at: string;
  } | null;
  seven_day?: {
    utilization: number;
    resets_at: string;
  } | null;
  seven_day_sonnet?: {
    utilization: number;
    resets_at: string;
  } | null;
  limits?: ClaudeRawLimit[] | null;
}

export interface ChatGptRawResponse {
  plan_type: string;
  rate_limit: {
    primary_window?: {
      used_percent: number;
      limit_window_seconds?: number;
      reset_after_seconds?: number;
      reset_at: number;
    } | null;
    secondary_window?: {
      used_percent: number;
      limit_window_seconds?: number;
      reset_after_seconds?: number;
      reset_at: number;
    } | null;
  };
  credits?: {
    has_credits: boolean;
    unlimited: boolean;
    overage_limit_reached: boolean;
    balance: string | null;
    approx_local_messages: number[];
    approx_cloud_messages: number[];
  } | null;
  rate_limit_reset_credits?: {
    available_count: number;
    applicable_available_count: number;
  } | null;
}

export interface CodeRabbitIncludedReviews {
  state?: "available" | "unavailable" | (string & {});
  reason?: string;
  repository?: string;
  limit?: number;
  remaining?: number;
  rollingWindowMs?: number;
  fullCapacityInMs?: number;
}

export interface CodeRabbitBillingPeriod {
  state?: "available" | "unavailable" | (string & {});
  reason?: string;
  scope?: string;
  usageBillingStatus?: string;
  user?: string;
  reviewsCount?: number;
  spendCents?: number;
  resetsAt?: string | null;
  reviewSpendingCap?: {
    scope?: string;
    limitCents?: number | null;
    isActive?: boolean;
  } | null;
}

export interface CodeRabbitCredits {
  state?: "available" | "unavailable" | (string & {});
  reason?: string;
  [key: string]: unknown;
}

/** The usage NDJSON event printed by `coderabbit usage --agent`. */
export interface CodeRabbitRawResponse {
  type?: string;
  phase?: string;
  status?: string;
  action?: string;
  message?: string;
  organization?: string;
  includedReviews?: CodeRabbitIncludedReviews;
  billingPeriod?: CodeRabbitBillingPeriod;
  reviewCredits?: {
    prepaid?: CodeRabbitCredits;
    legacyCli?: CodeRabbitCredits;
  };
  [key: string]: unknown;
}

export interface GeminiRawResponse {
  buckets?: Array<{
    resetTime: string;
    tokenType: string;
    modelId: string;
    remainingFraction: number;
    remainingAmount?: string;
  }>;
}

export interface MiniMaxRawResponse {
  model_remains: Array<{
    start_time: number;
    end_time: number;
    remains_time: number;
    current_interval_total_count: number;
    current_interval_usage_count: number;
    model_name: string;
    current_weekly_total_count: number;
    current_weekly_usage_count: number;
    weekly_start_time: number;
    weekly_end_time: number;
    weekly_remains_time: number;
    current_interval_status?: number;
    current_interval_remaining_percent?: number;
    current_weekly_status?: number;
    current_weekly_remaining_percent?: number;
  }>;
  base_resp: { status_code: number; status_msg: string };
}

export interface OllamaLegacyLimit {
  remaining_percent: number;
  resets_at: string;
}

export interface OllamaLegacyBalance {
  session: OllamaLegacyLimit;
  weekly: OllamaLegacyLimit;
}

export interface OllamaCreditsBalance {
  balance_usd: number;
  allowance_usd: number;
  period: {
    from: string;
    until: string;
  };
}

export interface OllamaRawResponse {
  included: OllamaLegacyBalance | OllamaCreditsBalance;
  purchased: {
    balance_usd: number;
  };
}

export interface OpenCodeGoMeter {
  status?: "ok" | "rate-limited" | (string & {});
  percent?: number;
  resetsAt?: string;
}

export interface OpenCodeGoRawResponse {
  usage?: {
    rolling?: OpenCodeGoMeter;
    weekly?: OpenCodeGoMeter;
    monthly?: OpenCodeGoMeter;
  };
}

export interface OpenCodeBudgetModel {
  providerID?: string;
  modelID?: string;
  name?: string;
  spentDollars?: number;
}

export interface OpenCodeBudget {
  ruleID: string;
  limitDollars: number;
  spentDollars: number;
  scope?: "each" | "combined" | (string & {});
  per?: "set" | "model" | (string & {});
  coverage?: "all" | "models" | (string & {});
  models?: OpenCodeBudgetModel[];
  vendors?: Array<{ id?: string; name?: string }>;
  inputPriceAtLeast?: number;
  picked?: boolean;
  shared?: boolean;
  resetsAt?: string;
}

export interface OpenCodeBillingStatus {
  billingMode?: string;
  mode?: string;
  balanceMicroCents?: number | string;
  creditLimitMicroCents?: number | string;
  availableMicroCents?: number | string;
  canPurchaseCredits?: boolean;
  canEnableAutoRecharge?: boolean;
}

export interface OpenCodeRawResponse {
  go: OpenCodeGoRawResponse | null;
  budgets: OpenCodeBudget[] | null;
  billing: OpenCodeBillingStatus | null;
}

export interface OpenRouterRawResponse {
  data: {
    label?: string;
    usage: number;
    limit: number | null;
    is_free_tier?: boolean;
    limit_remaining?: number | null;
    usage_daily?: number;
    usage_weekly?: number;
    usage_monthly?: number;
    limit_reset?: ResetInterval | null;
  };
}

export interface OpenRouterLimit {
  amount: number;
  interval: ResetInterval | null;
  used: number;
  remaining: number;
  usagePercent: number;
  resetTime: string | null;
}

export interface OpenRouterSpend {
  total: number;
  daily: number | null;
  weekly: number | null;
  monthly: number | null;
}

export interface OpenRouterUsage {
  isFreeTier: boolean;
  limit: OpenRouterLimit | null;
  spend: OpenRouterSpend;
}
