import { CHARACTER_LIMIT } from "../constants.js";

export enum ResponseFormat {
  MARKDOWN = "markdown",
  JSON = "json",
}

export function truncateIfNeeded<T extends object>(
  data: T & { items?: unknown[]; truncated?: boolean; truncation_message?: string },
  serialized: string
): string {
  if (serialized.length <= CHARACTER_LIMIT) return serialized;

  if (Array.isArray(data.items)) {
    const half = Math.max(1, Math.floor(data.items.length / 2));
    data.items = data.items.slice(0, half);
    data.truncated = true;
    data.truncation_message = `Response truncated to ${half} items. Use 'offset' or filters to page through results.`;
    return JSON.stringify(data, null, 2);
  }

  return serialized.slice(0, CHARACTER_LIMIT) + "\n\n[Response truncated — use filters or pagination to reduce output size]";
}

export function formatProductLine(name: string, id: number, sku: string): string {
  return `**${name}** (ID: ${id}${sku ? `, SKU: ${sku}` : ""})`;
}

export function severityBadge(severity: "critical" | "warning" | "info"): string {
  const map: Record<string, string> = {
    critical: "🔴 CRITICAL",
    warning: "🟡 WARNING",
    info: "🔵 INFO",
  };
  return map[severity] ?? severity.toUpperCase();
}
