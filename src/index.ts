import { ProviderName, LimitsClientOptions, StandardUsageResult, UsageSummary, Logger } from "@/types.js";
import { resolveLogger } from "@/utils.js";
import { AntigravityProvider, mapAntigravityUsage } from "@/providers/antigravity.js";
import { ClaudeProvider, mapClaudeUsage, scopedBucketKey as claudeScopedBucketKey } from "@/providers/claude.js";
import { ChatGptProvider } from "@/providers/chatgpt.js";
import { CodeRabbitProvider, mapCodeRabbitUsage } from "@/providers/coderabbit.js";
import { GeminiProvider } from "@/providers/gemini.js";
import { MiniMaxProvider } from "@/providers/minimax.js";
import { OllamaProvider, mapOllamaUsage } from "@/providers/ollama.js";
import { OpenCodeProvider, mapOpenCodeUsage } from "@/providers/opencode.js";
import { OpenRouterProvider } from "@/providers/openrouter.js";
import { BaseProvider } from "@/providers/base.js";

export * from "@/types.js";
export * from "@/utils.js";
export { BaseProvider };
export { AntigravityProvider, mapAntigravityUsage };
export { ClaudeProvider, mapClaudeUsage, claudeScopedBucketKey };
export { ChatGptProvider };
export { CodeRabbitProvider, mapCodeRabbitUsage };
export { GeminiProvider };
export { MiniMaxProvider };
export { OllamaProvider, mapOllamaUsage };
export { OpenCodeProvider, mapOpenCodeUsage };
export { OpenRouterProvider };

export class LimitsClient {
  private providers: Record<ProviderName, BaseProvider>;

  readonly logger: Logger;

  constructor(options?: LimitsClientOptions) {
    this.logger = resolveLogger(options?.logger);
    const withCacheDefault = <T extends { cacheTtlMs?: number }>(opts?: T): T =>
      ({ ...(opts ?? {}), cacheTtlMs: opts?.cacheTtlMs ?? options?.cacheTtlMs } as T);
    this.providers = {
      [ProviderName.Antigravity]: new AntigravityProvider(withCacheDefault(options?.antigravity)),
      [ProviderName.Claude]: new ClaudeProvider(withCacheDefault(options?.claude)),
      [ProviderName.ChatGpt]: new ChatGptProvider(withCacheDefault(options?.chatgpt)),
      [ProviderName.CodeRabbit]: new CodeRabbitProvider(withCacheDefault(options?.coderabbit)),
      [ProviderName.Gemini]: new GeminiProvider(withCacheDefault(options?.gemini)),
      [ProviderName.MiniMax]: new MiniMaxProvider(withCacheDefault(options?.minimax)),
      [ProviderName.Ollama]: new OllamaProvider(withCacheDefault(options?.ollama)),
      [ProviderName.OpenCode]: new OpenCodeProvider(withCacheDefault(options?.opencode)),
      [ProviderName.OpenRouter]: new OpenRouterProvider(withCacheDefault(options?.openrouter)),
    };
    for (const provider of Object.values(this.providers)) {
      provider.setLogger(this.logger);
    }
  }

  getProvider<T extends BaseProvider>(name: ProviderName): T {
    return this.providers[name] as T;
  }

  async fetchUsage(provider: ProviderName): Promise<StandardUsageResult> {
    return this.providers[provider].fetchUsage();
  }

  async fetchRawUsage(provider: ProviderName): Promise<any> {
    return this.providers[provider].fetchRawUsage();
  }

  async fetchSummary(provider: ProviderName): Promise<UsageSummary> {
    return this.providers[provider].fetchSummary();
  }

  async fetchAllUsage(): Promise<Record<ProviderName, StandardUsageResult>> {
    const names = Object.values(ProviderName);
    const results = await Promise.all(
      names.map(async (name) => {
        const res = await this.fetchUsage(name);
        return { name, res };
      })
    );
    return results.reduce((acc, curr) => {
      acc[curr.name] = curr.res;
      return acc;
    }, {} as Record<ProviderName, StandardUsageResult>);
  }

  async fetchAllRawUsage(): Promise<Record<ProviderName, any>> {
    const names = Object.values(ProviderName);
    const results = await Promise.all(
      names.map(async (name) => {
        try {
          const res = await this.fetchRawUsage(name);
          return { name, res };
        } catch (err: any) {
          this.logger.error(`Failed to fetch raw usage for ${name}: ${err.message || err}`);
          return { name, res: { error: err.message || err } };
        }
      })
    );
    return results.reduce((acc, curr) => {
      acc[curr.name] = curr.res;
      return acc;
    }, {} as Record<ProviderName, any>);
  }

  async fetchAllSummaries(): Promise<Record<ProviderName, UsageSummary>> {
    const names = Object.values(ProviderName);
    const results = await Promise.all(
      names.map(async (name) => {
        const res = await this.fetchSummary(name);
        return { name, res };
      })
    );
    return results.reduce((acc, curr) => {
      acc[curr.name] = curr.res;
      return acc;
    }, {} as Record<ProviderName, UsageSummary>);
  }
}
