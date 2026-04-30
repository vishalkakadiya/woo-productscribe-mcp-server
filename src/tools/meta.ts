import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { WooCommerceClient, handleWooError } from "../services/woocommerce.js";
import { stripHtml, extractMetaDescription } from "../utils/seo.js";
import { ResponseFormat, truncateIfNeeded } from "../utils/format.js";
import { META_DESCRIPTION_MAX_LENGTH, META_DESCRIPTION_MIN_LENGTH, DEFAULT_PER_PAGE, MAX_PER_PAGE } from "../constants.js";

const GenerateMetaInputSchema = z.object({
  product_ids: z.array(z.number().int().positive()).max(50).optional()
    .describe("Specific product IDs to generate meta descriptions for (max 50). Omit to use category/pagination."),
  category_id: z.number().int().positive().optional()
    .describe("Generate meta descriptions for all products in this category"),
  limit: z.number().int().min(1).max(MAX_PER_PAGE).default(DEFAULT_PER_PAGE)
    .describe("Products per page when using category_id (default: 20)"),
  offset: z.number().int().min(0).default(0)
    .describe("Pagination offset when using category_id"),
  skip_existing: z.boolean().default(true)
    .describe("Skip products that already have a meta description (default: true)"),
  include_keyword: z.boolean().default(true)
    .describe("Attempt to include product name as keyword anchor in meta"),
  apply_to_products: z.boolean().default(false)
    .describe("Save generated meta descriptions to WooCommerce immediately (default: false — preview only)"),
  response_format: z.nativeEnum(ResponseFormat).default(ResponseFormat.MARKDOWN)
    .describe("Output format: 'markdown' for human-readable or 'json' for machine-readable"),
}).strict();

type GenerateMetaInput = z.infer<typeof GenerateMetaInputSchema>;

function buildMetaPrompt(
  products: Array<{ id: number; name: string; description: string; short_description: string; categories: Array<{ name: string }> }>
): string {
  const productList = products
    .map((p, i) => {
      const plainDesc = stripHtml(p.description || p.short_description).slice(0, 300);
      const cat = p.categories.map((c) => c.name).join(", ") || "General";
      return `${i + 1}. ID: ${p.id} | Name: "${p.name}" | Category: ${cat}
   Description snippet: ${plainDesc || "No description available"}`;
    })
    .join("\n\n");

  return `You are an SEO copywriter. Write compelling meta descriptions for these WooCommerce products.

REQUIREMENTS for each meta description:
- Length: ${META_DESCRIPTION_MIN_LENGTH}–${META_DESCRIPTION_MAX_LENGTH} characters (HARD LIMIT: never exceed ${META_DESCRIPTION_MAX_LENGTH})
- Include the product name naturally
- Focus on primary benefit or unique selling point
- Include a soft call-to-action (e.g., "Shop now", "Discover", "Order today")
- Do NOT include price, shipping, or store name
- Write for humans first, search engines second

PRODUCTS:
${productList}

FORMAT YOUR RESPONSE EXACTLY (one entry per product, no extra text):
===META_DESCRIPTIONS===
ID: [product_id] | META: [meta description here]
ID: [product_id] | META: [meta description here]
...`;
}

function parseMetaDescriptions(raw: string): Record<number, string> {
  const result: Record<number, string> = {};
  const section = raw.match(/===META_DESCRIPTIONS===([\s\S]*?)$/);
  if (!section) return result;

  const lines = section[1].trim().split("\n");
  for (const line of lines) {
    const match = line.match(/ID:\s*(\d+)\s*\|\s*META:\s*(.+)/);
    if (match) {
      const id = parseInt(match[1], 10);
      const meta = match[2].trim().slice(0, META_DESCRIPTION_MAX_LENGTH);
      result[id] = meta;
    }
  }
  return result;
}

export function registerGenerateMetaTool(server: McpServer, woo: WooCommerceClient): void {
  server.registerTool(
    "productscribe_generate_meta_descriptions",
    {
      title: "Generate Meta Descriptions (Bulk)",
      description: `Bulk-generate SEO meta descriptions for WooCommerce products. Returns a structured prompt for Claude to generate descriptions within the 160-character SERP limit.

Can target specific product IDs or an entire category. Optionally skips products that already have meta descriptions. Optionally applies results directly to WooCommerce via Yoast/Rank Math meta fields.

Args:
  - product_ids (number[], optional): Specific product IDs (max 50). Takes priority over category_id.
  - category_id (number, optional): Generate for all products in this category
  - limit (number): Products per page for category mode (default: 20)
  - offset (number): Pagination offset for category mode
  - skip_existing (boolean): Skip products with existing meta description (default: true)
  - include_keyword (boolean): Include product name as keyword anchor (default: true)
  - apply_to_products (boolean): Save to WooCommerce after generation (default: false)
  - response_format ('markdown'|'json'): Output format

Returns:
  {
    "total_products": number,
    "products_needing_meta": number,
    "generation_prompt": string,
    "products": [{ "id": number, "name": string, "has_existing_meta": boolean }],
    "applied": boolean
  }

Examples:
  - "Generate meta descriptions for my whole store" → no filters, apply_to_products=false
  - "Bulk meta for category 3, skip products that already have them" → category_id=3, skip_existing=true
  - "Generate and apply metas for products [101, 102, 103]" → product_ids=[101,102,103], apply_to_products=true`,
      inputSchema: GenerateMetaInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (params: GenerateMetaInput) => {
      try {
        let products: Array<{
          id: number; name: string; description: string;
          short_description: string; categories: Array<{ name: string }>;
          meta_data?: Array<{ key: string; value: string }>;
        }> = [];

        let total = 0;

        if (params.product_ids && params.product_ids.length > 0) {
          const fetched = await Promise.all(params.product_ids.map((id) => woo.getProduct(id)));
          products = fetched;
          total = fetched.length;
        } else if (params.category_id) {
          const result = await woo.getProductsByCategory(
            params.category_id,
            Math.floor(params.offset / params.limit) + 1,
            params.limit
          );
          products = result.products;
          total = result.total;
        } else {
          const result = await woo.getProducts({
            per_page: params.limit,
            page: Math.floor(params.offset / params.limit) + 1,
          });
          products = result.products;
          total = result.total;
        }

        const productsWithMetaStatus = products.map((p) => ({
          ...p,
          existing_meta: extractMetaDescription(p),
        }));

        const toGenerate = params.skip_existing
          ? productsWithMetaStatus.filter((p) => !p.existing_meta)
          : productsWithMetaStatus;

        const generationPrompt = toGenerate.length > 0
          ? buildMetaPrompt(toGenerate)
          : "All selected products already have meta descriptions.";

        const output = {
          total_products: total,
          products_needing_meta: toGenerate.length,
          skip_existing: params.skip_existing,
          apply_to_products: params.apply_to_products,
          generation_prompt: generationPrompt,
          products: productsWithMetaStatus.map((p) => ({
            id: p.id,
            name: p.name,
            has_existing_meta: Boolean(p.existing_meta),
            existing_meta: p.existing_meta || null,
          })),
          applied: false,
        };

        if (params.response_format === ResponseFormat.JSON) {
          const serialized = JSON.stringify(output, null, 2);
          return {
            content: [{ type: "text" as const, text: truncateIfNeeded(output as Parameters<typeof truncateIfNeeded>[0], serialized) }],
            structuredContent: output,
          };
        }

        const lines = [
          "# Bulk Meta Description Generation",
          "",
          `**Total products:** ${total} | **Needing meta:** ${toGenerate.length} | **Apply immediately:** ${params.apply_to_products}`,
          "",
          "## Products",
          ...productsWithMetaStatus.map(
            (p) => `- ${p.existing_meta ? "✅" : "❌"} **${p.name}** (ID: ${p.id}) — ${p.existing_meta ? "Has meta" : "Needs meta"}`
          ),
          "",
        ];

        if (toGenerate.length === 0) {
          lines.push("✅ All products already have meta descriptions. Set `skip_existing: false` to regenerate.");
        } else {
          lines.push("## Generation Prompt for Claude");
          lines.push("```");
          lines.push(generationPrompt);
          lines.push("```");
          lines.push("");
          lines.push("> **Next Step:** Ask Claude to generate meta descriptions using the prompt above, then parse the `===META_DESCRIPTIONS===` section and call `productscribe_apply_generated_content` for each product.");
        }

        if (total > params.offset + params.limit) {
          lines.push("", `---`, `*Showing ${params.limit} products. Use \`offset: ${params.offset + params.limit}\` to continue.*`);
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
