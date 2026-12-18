const MAX_PREVIEW_STRING = 120;
const MAX_PREVIEW_ARRAY_ITEMS = 2;
const MAX_PREVIEW_OBJECT_KEYS = 12;
const MAX_SCHEMA_KEYS = 20;

interface FieldStat {
  types: Set<string>;
  stringLengths: number[];
}

function getValueType(val: unknown): string {
  if (val === null) return "null";
  if (Array.isArray(val)) return `array[${val.length}]`;
  return typeof val;
}

function collectObjectFieldStats(
  items: Record<string, unknown>[]
): Map<string, FieldStat> {
  const stats = new Map<string, FieldStat>();
  const sample = items.slice(0, 50);

  for (const item of sample) {
    for (const [key, val] of Object.entries(item)) {
      let entry = stats.get(key);
      if (!entry) {
        entry = { types: new Set(), stringLengths: [] };
        stats.set(key, entry);
      }
      entry.types.add(getValueType(val));
      if (typeof val === "string") {
        entry.stringLengths.push(val.length);
      }
    }
  }
  return stats;
}

function formatFieldStats(stats: Map<string, FieldStat>): string {
  const entries = Array.from(stats.entries()).slice(0, MAX_SCHEMA_KEYS);
  const parts = entries.map(([key, stat]) => {
    const typeLabel = Array.from(stat.types).join("|");
    if (stat.stringLengths.length > 0) {
      const avg = Math.round(
        stat.stringLengths.reduce((a, b) => a + b, 0) /
          stat.stringLengths.length
      );
      if (avg > 150) {
        return `${key} (${typeLabel}, avg ${avg} chars)`;
      }
    }
    return `${key} (${typeLabel})`;
  });

  if (stats.size > MAX_SCHEMA_KEYS) {
    parts.push(`... +${stats.size - MAX_SCHEMA_KEYS} more keys`);
  }
  return parts.join(", ");
}

function truncateForPreview(val: unknown, depth = 0): unknown {
  if (typeof val === "string") {
    return val.length > MAX_PREVIEW_STRING
      ? val.slice(0, MAX_PREVIEW_STRING) + `... (+${val.length - MAX_PREVIEW_STRING} chars)`
      : val;
  }
  if (val === null || typeof val !== "object") {
    return val;
  }
  if (depth >= 3) {
    return Array.isArray(val) ? `[Array(${val.length})]` : "{...}";
  }
  if (Array.isArray(val)) {
    const sliced = val
      .slice(0, MAX_PREVIEW_ARRAY_ITEMS)
      .map((item) => truncateForPreview(item, depth + 1));
    if (val.length > MAX_PREVIEW_ARRAY_ITEMS) {
      sliced.push(`... (+${val.length - MAX_PREVIEW_ARRAY_ITEMS} more items)`);
    }
    return sliced;
  }

  const obj = val as Record<string, unknown>;
  const entries = Object.entries(obj);
  const out: Record<string, unknown> = {};
  for (const [k, v] of entries.slice(0, MAX_PREVIEW_OBJECT_KEYS)) {
    out[k] = truncateForPreview(v, depth + 1);
  }
  if (entries.length > MAX_PREVIEW_OBJECT_KEYS) {
    out["..."] = `+${entries.length - MAX_PREVIEW_OBJECT_KEYS} more keys`;
  }
  return out;
}

export function summarizeJson(data: unknown): {
  structure: string;
  keysLine: string;
  preview: string;
} {
  if (Array.isArray(data)) {
    const firstObj = data.find(
      (item): item is Record<string, unknown> =>
        typeof item === "object" && item !== null && !Array.isArray(item)
    );

    if (firstObj) {
      const objItems = data.filter(
        (item): item is Record<string, unknown> =>
          typeof item === "object" && item !== null && !Array.isArray(item)
      );
      const stats = collectObjectFieldStats(objItems);
      return {
        structure: `Array[${data.length}] of objects`,
        keysLine: `Keys: ${formatFieldStats(stats)}`,
        preview: JSON.stringify(truncateForPreview(data), null, 2),
      };
    }

    const elemTypes = Array.from(
      new Set(data.slice(0, 50).map((item) => getValueType(item)))
    ).join("|");
    return {
      structure: `Array[${data.length}] of ${elemTypes || "unknown"}`,
      keysLine: "",
      preview: JSON.stringify(truncateForPreview(data), null, 2),
    };
  }

  if (typeof data === "object" && data !== null) {
    const obj = data as Record<string, unknown>;
    const stats = collectObjectFieldStats([obj]);
    return {
      structure: `Object with ${Object.keys(obj).length} top-level keys`,
      keysLine: `Keys: ${formatFieldStats(stats)}`,
      preview: JSON.stringify(truncateForPreview(obj), null, 2),
    };
  }

  return {
    structure: `Primitive (${typeof data})`,
    keysLine: "",
    preview: JSON.stringify(truncateForPreview(data)),
  };
}
