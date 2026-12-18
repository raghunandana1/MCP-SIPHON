import { randomBytes } from "node:crypto";

export interface CacheEntry {
  id: string;
  toolName: string;
  rawText: string;
  parsedJson?: unknown;
  isJson: boolean;
  rawTokens: number;
  summaryTokens: number;
  createdAt: number;
  expiresAt: number;
}

export type CacheLookupResult =
  | { status: "hit"; entry: CacheEntry }
  | { status: "expired"; id: string; expiredAt: number }
  | { status: "missing"; id: string };

export interface SieveStatsSnapshot {
  totalToolCalls: number;
  sievedCalls: number;
  passthroughCalls: number;
  helperCalls: number;
  rawTokensTotal: number;
  summaryTokensTotal: number;
  helperTokensReturned: number;
  grossTokensSaved: number;
  netTokensSaved: number;
  activeCacheEntries: number;
}

export class SieveCache {
  private readonly entries = new Map<string, CacheEntry>();
  private readonly expiredIds = new Map<string, number>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;

  constructor(
    ttlMs: number,
    maxEntries: number,
    now: () => number = () => Date.now()
  ) {
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
    this.now = now;
  }

  private generateId(): string {
    let id: string;
    do {
      id = `out_${randomBytes(2).toString("hex")}`;
    } while (this.entries.has(id) || this.expiredIds.has(id));
    return id;
  }

  set(params: {
    toolName: string;
    rawText: string;
    parsedJson?: unknown;
    isJson: boolean;
    rawTokens: number;
    summaryTokens: number;
  }): CacheEntry {
    this.pruneExpired();

    if (this.entries.size >= this.maxEntries) {
      // Map preserves insertion order; first key is least-recently-used.
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey !== undefined) {
        this.entries.delete(oldestKey);
      }
    }

    const createdAt = this.now();
    const id = this.generateId();
    const entry: CacheEntry = {
      id,
      toolName: params.toolName,
      rawText: params.rawText,
      parsedJson: params.parsedJson,
      isJson: params.isJson,
      rawTokens: params.rawTokens,
      summaryTokens: params.summaryTokens,
      createdAt,
      expiresAt: createdAt + this.ttlMs,
    };

    this.entries.set(id, entry);
    return entry;
  }

  get(id: string): CacheLookupResult {
    const existing = this.entries.get(id);
    const current = this.now();

    if (existing) {
      if (current > existing.expiresAt) {
        this.entries.delete(id);
        this.expiredIds.set(id, existing.expiresAt);
        return { status: "expired", id, expiredAt: existing.expiresAt };
      }
      // Refresh LRU position on hit.
      this.entries.delete(id);
      this.entries.set(id, existing);
      return { status: "hit", entry: existing };
    }

    const expiredAt = this.expiredIds.get(id);
    if (expiredAt !== undefined) {
      return { status: "expired", id, expiredAt };
    }

    return { status: "missing", id };
  }

  get size(): number {
    this.pruneExpired();
    return this.entries.size;
  }

  private pruneExpired(): void {
    const current = this.now();
    for (const [id, entry] of this.entries) {
      if (current > entry.expiresAt) {
        this.entries.delete(id);
        this.expiredIds.set(id, entry.expiresAt);
      }
    }
    // Keep expiredIds bounded so long-running processes don't leak memory.
    while (this.expiredIds.size > this.maxEntries * 4) {
      const oldest = this.expiredIds.keys().next().value;
      if (oldest === undefined) break;
      this.expiredIds.delete(oldest);
    }
  }
}

export class StatsTracker {
  private totalToolCalls = 0;
  private sievedCalls = 0;
  private passthroughCalls = 0;
  private helperCalls = 0;
  private rawTokensTotal = 0;
  private summaryTokensTotal = 0;
  private helperTokensReturned = 0;

  recordPassthrough(tokens: number): void {
    this.totalToolCalls++;
    this.passthroughCalls++;
    this.rawTokensTotal += tokens;
    this.summaryTokensTotal += tokens;
  }

  recordSieved(rawTokens: number, summaryTokens: number): void {
    this.totalToolCalls++;
    this.sievedCalls++;
    this.rawTokensTotal += rawTokens;
    this.summaryTokensTotal += summaryTokens;
  }

  recordHelperCall(returnedTokens: number): void {
    this.helperCalls++;
    this.helperTokensReturned += returnedTokens;
  }

  snapshot(activeCacheEntries: number): SieveStatsSnapshot {
    const grossTokensSaved = Math.max(
      0,
      this.rawTokensTotal - this.summaryTokensTotal
    );
    const netTokensSaved = Math.max(
      0,
      grossTokensSaved - this.helperTokensReturned
    );

    return {
      totalToolCalls: this.totalToolCalls,
      sievedCalls: this.sievedCalls,
      passthroughCalls: this.passthroughCalls,
      helperCalls: this.helperCalls,
      rawTokensTotal: this.rawTokensTotal,
      summaryTokensTotal: this.summaryTokensTotal,
      helperTokensReturned: this.helperTokensReturned,
      grossTokensSaved,
      netTokensSaved,
      activeCacheEntries,
    };
  }
}
