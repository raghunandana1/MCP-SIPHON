import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { SieveCache, StatsTracker } from "../cache.js";
import { capHelperOutput, resolveCacheEntry, withWorkerSlot } from "./common.js";

const DEFAULT_QUERY_TIMEOUT_MS = 1000;
const requireFromModule = createRequire(import.meta.url);
const JMESPATH_MODULE_URL = pathToFileURL(
  requireFromModule.resolve("@jmespath-community/jmespath")
).href;

export interface SieveQueryArgs {
  id: string;
  expr: string;
}

const JMESPATH_WORKER_SRC = `
import { parentPort, workerData } from "node:worker_threads";

const { data, expr, jmespathUrl } = workerData;
try {
  const { search } = await import(jmespathUrl);
  const result = search(data, expr);
  const formatted = result === undefined ? "null" : JSON.stringify(result, null, 2);
  parentPort.postMessage({ ok: true, formatted });
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  parentPort.postMessage({ ok: false, error: message });
}
`;

function runJmespathInWorker(
  data: unknown,
  expr: string,
  timeoutMs: number
): Promise<
  | { status: "ok"; formatted: string }
  | { status: "error"; message: string }
  | { status: "timeout" }
> {
  return withWorkerSlot(
    () =>
      new Promise((resolve) => {
        const worker = new Worker(JMESPATH_WORKER_SRC, {
          eval: true,
          workerData: { data, expr, jmespathUrl: JMESPATH_MODULE_URL },
        });

        let settled = false;
        const finish = (
          res:
            | { status: "ok"; formatted: string }
            | { status: "error"; message: string }
            | { status: "timeout" }
        ) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          void worker.terminate();
          resolve(res);
        };

        const timer = setTimeout(() => finish({ status: "timeout" }), timeoutMs);

        worker.once(
          "message",
          (msg: { ok: boolean; formatted?: string; error?: string }) => {
            if (msg.ok) {
              finish({ status: "ok", formatted: msg.formatted ?? "null" });
            } else {
              finish({ status: "error", message: msg.error ?? "Unknown error" });
            }
          }
        );

        worker.once("error", (err) => {
          const message = err instanceof Error ? err.message : String(err);
          finish({ status: "error", message });
        });
      })
  );
}

export async function handleSieveQuery(
  args: SieveQueryArgs,
  cache: SieveCache,
  stats: StatsTracker,
  maxHelperTokens: number,
  timeoutMs: number = DEFAULT_QUERY_TIMEOUT_MS
): Promise<{ text: string; isError?: boolean }> {
  const resolved = resolveCacheEntry(cache, args.id);
  if (!resolved.ok) {
    return { text: resolved.errorText, isError: true };
  }

  const { entry } = resolved;
  if (!entry.isJson) {
    return {
      text: `[mcp-siphon] Cache ID "${args.id}" is plain text, not JSON. Use sieve_grep or sieve_slice instead.`,
      isError: true,
    };
  }

  const workerRes = await runJmespathInWorker(
    entry.parsedJson,
    args.expr,
    timeoutMs
  );

  if (workerRes.status === "timeout") {
    return {
      text: `[mcp-siphon] JMESPath query "${args.expr}" timed out after ${timeoutMs}ms. Simplify the expression.`,
      isError: true,
    };
  }

  if (workerRes.status === "error") {
    return {
      text: `[mcp-siphon] Invalid JMESPath expression "${args.expr}": ${workerRes.message}`,
      isError: true,
    };
  }

  const capped = capHelperOutput(
    workerRes.formatted,
    maxHelperTokens,
    "Narrow your JMESPath expression (e.g. slice arrays with [0:10] or project fewer fields)."
  );
  stats.recordHelperCall(capped.tokens);

  return { text: capped.text };
}
