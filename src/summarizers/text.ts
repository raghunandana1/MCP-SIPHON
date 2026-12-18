const HEAD_LINES = 15;
const TAIL_LINES = 10;
const MAX_LINE_CHARS = 240;

function truncateLine(line: string): string {
  if (line.length <= MAX_LINE_CHARS) return line;
  return line.slice(0, MAX_LINE_CHARS) + `... (+${line.length - MAX_LINE_CHARS} chars)`;
}

/**
 * Collapses consecutive identical lines (common in stack traces and logs).
 */
export function deduplicateLines(lines: string[]): string[] {
  const result: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const current = lines[i];
    let count = 1;
    while (i + count < lines.length && lines[i + count] === current) {
      count++;
    }
    if (count > 1) {
      result.push(`${truncateLine(current)} [×${count} repeats]`);
    } else {
      result.push(truncateLine(current));
    }
    i += count;
  }

  return result;
}

export function summarizeText(rawText: string): {
  structure: string;
  preview: string;
} {
  const rawLines = rawText.split(/\r?\n/);
  const deduped = deduplicateLines(rawLines);
  const repeatsCollapsed = rawLines.length - deduped.length;

  const structureParts = [`Text (${rawLines.length} lines`];
  if (repeatsCollapsed > 0) {
    structureParts.push(`, ${repeatsCollapsed} consecutive duplicate lines collapsed`);
  }
  structureParts.push(")");

  let previewLines: string[];
  if (deduped.length <= HEAD_LINES + TAIL_LINES + 2) {
    previewLines = deduped;
  } else {
    const omitted = deduped.length - HEAD_LINES - TAIL_LINES;
    previewLines = [
      ...deduped.slice(0, HEAD_LINES),
      `... (${omitted} lines omitted) ...`,
      ...deduped.slice(-TAIL_LINES),
    ];
  }

  return {
    structure: structureParts.join(""),
    preview: previewLines.join("\n"),
  };
}
