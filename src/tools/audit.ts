import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { WooCommerceClient, handleWooError } from "../services/woocommerce.js";
import { extractMetaDescription } from "../utils/seo.js";
import { ResponseFormat, severityBadge, truncateIfNeeded } from "../utils/format.js";
import { ContentAuditResult, ContentIssue } from "../types.js";
import { DEFAULT_PER_PAGE, MAX_PER_PAGE } from "../constants.js";

const AuditInputSchema = z.object({
  category_id: z.number().int().positive().optional()
    .describe("Filter audit to products in a specific category ID (optional)"),
  status: z.enum(["publish", "draft", "private", "any"]).default("publish")
    .describe("Product status to audit"),
  limit: z.number().int().min(1).max(MAX_PER_PAGE).default(DEFAULT_PER_PAGE)
    .describe("Number of products to audit per page (1–100, default: 20)"),
  offset: z.number().int().min(0).default(0)
    .describe("Number of products to skip for pagination"),
  severity_filter: z.enum(["all", "critical", "warning"]).default("all")
    .describe("Show only products with issues of this severity or higher"),
  response_format: z.nativeEnum(ResponseFormat).default(ResponseFormat.MARKDOWN)
    .describe("Output format: 'markdown' for human-readable or 'json' for machine-readable"),
}).strict();

type AuditInput = z.infer<typeof AuditInputSchema>;

function auditProduct(product: {
  id: number;
  name: string;
  sku: string;
  description: string;
  short_description: string;
  images: Array<{ alt: string; src: string }>;
  meta_data?: Array<{ key: string; value: string }>;
  permalink: string;
}): ContentAuditResult {
  const issues: ContentIssue[] = [];

  if (!product.description || product.description.trim().length < 50) {
    issues.push({
      field: "description",
      severity: "critical",
      message: product.description ? "Description exists but is too short (< 50 chars)" : "Long description is missing",
    });
  }

  if (!product.short_description || product.short_description.trim().length < 20) {
    issues.push({
      field: "short_description",
      severity: "critical",
      message: product.short_description ? "Short description too short (< 20 chars)" : "Short description is missing",
    });
  }

  const imagesWithoutAlt = product.images.filter((img) => !img.alt || img.alt.trim() === "");
  if (product.images.length === 0) {
    issues.push({ field: "images", severity: "warning", message: "No product images uploaded" });
  } else if (imagesWithoutAlt.length > 0) {
    issues.push({
      field: "image_alt",
      severity: "warning",
      message: `${imagesWithoutAlt.length} image(s) missing alt text`,
    });
  }

  const metaDesc = extractMetaDescription(product);
  if (!metaDesc) {
    issues.push({
      field: "meta_description",
      severity: "warning",
      message: "Meta description missing (Yoast SEO or Rank Math not configured)",
    });
  }

  // Scoring: start at 100, deduct per issue
  const deductions = issues.reduce((acc, i) => {
    return acc + (i.severity === "critical" ? 25 : i.severity === "warning" ? 10 : 5);
  }, 0);

  return {
    product_id: product.id,
    product_name: product.name,
    sku: product.sku,
    issues,
    score: Math.max(0, 100 - deductions),
    permalink: product.permalink,
  };
}

export function registerAuditTool(server: McpServer, woo: WooCommerceClient): void {
  server.registerTool(
    "productscribe_audit_product_content",
    {
      title: "Audit Product Content",
      description: `Scan WooCommerce products and report content gaps: missing descriptions, short descriptions, image alt text, and meta descriptions.

Returns a scored audit report for each product (0–100). Score deductions:
- Missing/too-short description: -25 each
- Missing/too-short short description: -25
- Missing image alt text: -10 per image
- Missing meta description: -10

Args:
  - category_id (number, optional): Limit audit to a specific category
  - status ('publish'|'draft'|'private'|'any'): Product status to audit (default: 'publish')
  - limit (number): Products per page, 1–100 (default: 20)
  - offset (number): Pagination offset (default: 0)
  - severity_filter ('all'|'critical'|'warning'): Show only products with issues at this level
  - response_format ('markdown'|'json'): Output format (default: 'markdown')

Returns (JSON schema):
  {
    "total": number,
    "count": number,
    "offset": number,
    "has_more": boolean,
    "summary": { "total_products": number, "products_with_issues": number, "critical_count": number, "warning_count": number },
    "results": [{ "product_id": number, "product_name": string, "sku": string, "score": number, "issues": [...], "permalink": string }]
  }

Examples:
  - "Find all products missing descriptions" → audit with severity_filter='critical'
  - "Check image alt text for category 5" → audit with category_id=5
  - "Full content audit of my store" → audit with no filters`,
      inputSchema: AuditInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (params: AuditInput) => {
      try {
        const page = Math.floor(params.offset / params.limit) + 1;

        const { products, total } = await woo.getProducts({
          per_page: params.limit,
          page,
          ...(params.category_id ? { category: params.category_id } : {}),
          status: params.status === "any" ? undefined : params.status,
        });

        let results = products.map(auditProduct);

        if (params.severity_filter !== "all") {
          results = results.filter((r) =>
            r.issues.some((i) => {
              if (params.severity_filter === "critical") return i.severity === "critical";
              return i.severity === "critical" || i.severity === "warning";
            })
          );
        }

        const summary = {
          total_products: total,
          products_with_issues: results.filter((r) => r.issues.length > 0).length,
          critical_count: results.reduce(
            (acc, r) => acc + r.issues.filter((i) => i.severity === "critical").length,
            0
          ),
          warning_count: results.reduce(
            (acc, r) => acc + r.issues.filter((i) => i.severity === "warning").length,
            0
          ),
        };

        const output = {
          total,
          count: results.length,
          offset: params.offset,
          has_more: total > params.offset + params.limit,
          next_offset: total > params.offset + params.limit ? params.offset + params.limit : undefined,
          summary,
          results,
        };

        if (params.response_format === ResponseFormat.JSON) {
          const serialized = JSON.stringify(output, null, 2);
          return {
            content: [{ type: "text" as const, text: truncateIfNeeded(output as Parameters<typeof truncateIfNeeded>[0], serialized) }],
            structuredContent: output,
          };
        }

        const lines: string[] = [
          "# Product Content Audit",
          "",
          `**Total products:** ${total} | **Audited:** ${results.length} | **With issues:** ${summary.products_with_issues}`,
          `**Critical issues:** ${summary.critical_count} | **Warnings:** ${summary.warning_count}`,
          "",
        ];

        if (results.length === 0) {
          lines.push("✅ No products found matching your filters.");
        }

        for (const result of results) {
          const scoreEmoji = result.score >= 80 ? "🟢" : result.score >= 50 ? "🟡" : "🔴";
          lines.push(`## ${scoreEmoji} ${result.product_name} (ID: ${result.product_id})`);
          lines.push(`**Score:** ${result.score}/100 | **SKU:** ${result.sku || "N/A"}`);
          lines.push(`**URL:** ${result.permalink}`);
          if (result.issues.length === 0) {
            lines.push("✅ No issues found");
          } else {
            for (const issue of result.issues) {
              lines.push(`- ${severityBadge(issue.severity)}: \`${issue.field}\` — ${issue.message}`);
            }
          }
          lines.push("");
        }

        if (output.has_more) {
          lines.push(`---`);
          lines.push(`*Showing ${params.limit} products. Use \`offset: ${output.next_offset}\` to see more.*`);
        }

        return {
          content: [{ type: "text" as const, text: lines.join("\n") }],
          structuredContent: output,
        };
      } catch (error) {
        return {
          content: [{ type: "text" as const, text: handleWooError(error) }],
          isError: true,
        };
      }
    }
  );
}
