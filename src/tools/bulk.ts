import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { WooCommerceClient, handleWooError } from "../services/woocommerce.js";
import { stripHtml } from "../utils/seo.js";
import { ResponseFormat, truncateIfNeeded } from "../utils/format.js";
import { DEFAULT_PER_PAGE, MAX_PER_PAGE } from "../constants.js";

const BrandVoiceGuidelinesSchema = z.object({
  tone: z.array(z.string()).optional(),
  vocabulary_style: z.string().optional(),
  sentence_structure: z.string().optional(),
  avg_description_length: z.number().optional(),
  formatting_patterns: z.array(z.string()).optional(),
  value_propositions: z.array(z.string()).optional(),
}).optional();

const BulkApplyInputSchema = z.object({
  category_id: z.number().int().positive()
    .describe("Category ID — generate descriptions for all products in this category"),
  template: z.string().min(20).max(2000)
    .describe("Content template with placeholders: {product_name}, {key_feature}, {category}, {benefit}. Example: 'Discover our {product_name} — {key_feature}. Perfect for {benefit}.'"),
  brand_voice_guidelines: BrandVoiceGuidelinesSchema
    .describe("Brand voice profile from productscribe_analyze_brand_voice (optional but recommended)"),
  target_keyword_pattern: z.string().max(100).optional()
    .describe("SEO keyword pattern using {product_name} placeholder (e.g., 'buy {product_name} online')"),
  limit: z.number().int().min(1).max(MAX_PER_PAGE).default(DEFAULT_PER_PAGE)
    .describe("Products per batch (1–100, default: 20)"),
  offset: z.number().int().min(0).default(0)
    .describe("Pagination offset for processing in batches"),
  skip_products_with_descriptions: z.boolean().default(true)
    .describe("Skip products that already have a description of 100+ chars (default: true)"),
  response_format: z.nativeEnum(ResponseFormat).default(ResponseFormat.MARKDOWN)
    .describe("Output format: 'markdown' or 'json'"),
}).strict();

type BulkApplyInput = z.infer<typeof BulkApplyInputSchema>;

function buildBulkGenerationPrompt(
  products: Array<{
    id: number;
    name: string;
    sku: string;
    categories: Array<{ name: string }>;
    attributes: Array<{ name: string; options: string[] }>;
    description: string;
  }>,
  params: BulkApplyInput,
  categoryName: string
): string {
  const voice = params.brand_voice_guidelines;
  const voiceSection = voice
    ? `BRAND VOICE:
- Tone: ${voice.tone?.join(", ") ?? "professional"}
- Style: ${voice.vocabulary_style ?? "clear and accessible"}
- Sentence structure: ${voice.sentence_structure ?? "medium length"}
- Formatting: ${voice.formatting_patterns?.join(", ") ?? "HTML paragraphs and lists"}`
    : "BRAND VOICE: Professional, customer-focused, clear.";

  const productList = products
    .map((p, i) => {
      const attrs = p.attributes.map((a) => `${a.name}: ${a.options.slice(0, 3).join(", ")}`).join(" | ");
      return `${i + 1}. ID: ${p.id} | "${p.name}"${p.sku ? ` (SKU: ${p.sku})` : ""}
   Attributes: ${attrs || "None specified"}
   Existing description: ${p.description ? stripHtml(p.description).slice(0, 150) + "..." : "NONE"}`;
    })
    .join("\n\n");

  return `You are an eCommerce copywriter doing bulk product description work for a WooCommerce store.

CATEGORY: ${categoryName}
TEMPLATE TO FOLLOW: "${params.template}"
SEO KEYWORD PATTERN: ${params.target_keyword_pattern ? `"${params.target_keyword_pattern}" (replace {product_name} with actual name)` : "None specified"}

${voiceSection}

TARGET WORD COUNT: ${voice?.avg_description_length ?? 200}+ words per description

PRODUCTS TO WRITE (${products.length} total):
${productList}

INSTRUCTIONS:
1. For each product, write a LONG DESCRIPTION (HTML) and SHORT DESCRIPTION (plain text max 50 words)
2. Follow the template structure but make each description unique and specific to that product
3. Use the product attributes to make descriptions concrete
4. Apply the brand voice consistently across ALL products
5. Include SEO keyword naturally if provided

FORMAT YOUR RESPONSE EXACTLY (repeat this block for each product):
===PRODUCT_START===
ID: [product_id]
LONG:
[HTML description here]
SHORT:
[Short description here, max 50 words]
===PRODUCT_END===`;
}

export function registerBulkApplyTool(server: McpServer, woo: WooCommerceClient): void {
  server.registerTool(
    "productscribe_bulk_apply_template",
    {
      title: "Bulk Apply Description Template (Category)",
      description: `Generate consistent product descriptions for an entire WooCommerce category using a template and brand voice guidelines.

Returns a batch generation prompt for Claude to write descriptions for all products at once, with a preview of all changes before any are applied. Supports pagination for large categories.

Args:
  - category_id (number): Target category ID
  - template (string): Content template with {product_name}, {key_feature}, {category}, {benefit} placeholders
  - brand_voice_guidelines (object, optional): Voice profile from productscribe_analyze_brand_voice
  - target_keyword_pattern (string, optional): SEO pattern using {product_name} (e.g., 'buy {product_name}')
  - limit (number): Products per batch, 1–100 (default: 20)
  - offset (number): Batch pagination offset
  - skip_products_with_descriptions (boolean): Skip products with 100+ char descriptions (default: true)
  - response_format ('markdown'|'json'): Output format

Returns:
  {
    "category_id": number,
    "category_name": string,
    "total_products_in_category": number,
    "products_in_batch": number,
    "products_to_update": number,
    "generation_prompt": string,     // Paste to Claude for bulk generation
    "products_preview": [{ "id": number, "name": string, "will_update": boolean }],
    "has_more": boolean,
    "next_offset": number
  }

Examples:
  - "Rewrite all Electronics descriptions using my brand template" → category_id=5, template='...', brand_voice_guidelines=<profile>
  - "Batch process 200 imported products, 20 at a time" → use offset pagination with limit=20`,
      inputSchema: BulkApplyInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (params: BulkApplyInput) => {
      try {
        const page = Math.floor(params.offset / params.limit) + 1;
        const { products, total } = await woo.getProductsByCategory(
          params.category_id,
          page,
          params.limit
        );

        // Get category name
        const categories = await woo.getCategories();
        const category = categories.find((c) => c.id === params.category_id);
        const categoryName = category?.name ?? `Category ${params.category_id}`;

        const productsToUpdate = params.skip_products_with_descriptions
          ? products.filter((p) => !p.description || stripHtml(p.description).length < 100)
          : products;

        const generationPrompt =
          productsToUpdate.length > 0
            ? buildBulkGenerationPrompt(productsToUpdate, params, categoryName)
            : "All products in this batch already have descriptions. Set skip_products_with_descriptions=false to regenerate.";

        const output = {
          category_id: params.category_id,
          category_name: categoryName,
          total_products_in_category: total,
          products_in_batch: products.length,
          products_to_update: productsToUpdate.length,
          skip_existing: params.skip_products_with_descriptions,
          generation_prompt: generationPrompt,
          products_preview: products.map((p) => ({
            id: p.id,
            name: p.name,
            sku: p.sku,
            has_description: Boolean(p.description && stripHtml(p.description).length >= 100),
            will_update: productsToUpdate.some((u) => u.id === p.id),
          })),
          has_more: total > params.offset + params.limit,
          next_offset: total > params.offset + params.limit ? params.offset + params.limit : undefined,
        };

        if (params.response_format === ResponseFormat.JSON) {
          const serialized = JSON.stringify(output, null, 2);
          return {
            content: [{ type: "text" as const, text: truncateIfNeeded(output as Parameters<typeof truncateIfNeeded>[0], serialized) }],
            structuredContent: output,
          };
        }

        const lines = [
          `# Bulk Template: ${categoryName}`,
          "",
          `**Category:** ${categoryName} (ID: ${params.category_id})`,
          `**Total in category:** ${total} | **This batch:** ${products.length} | **To update:** ${productsToUpdate.length}`,
          `**Batch:** ${params.offset + 1}–${Math.min(params.offset + params.limit, total)} of ${total}`,
          "",
          "## Products in This Batch",
          ...products.map(
            (p) =>
              `- ${productsToUpdate.some((u) => u.id === p.id) ? "✏️ Will update" : "⏭️ Skip"} **${p.name}** (ID: ${p.id})`
          ),
          "",
        ];

        if (productsToUpdate.length === 0) {
          lines.push("✅ All products in this batch have descriptions. Set `skip_products_with_descriptions: false` to regenerate.");
        } else {
          lines.push("## Generation Prompt for Claude");
          lines.push("```");
          lines.push(generationPrompt);
          lines.push("```");
          lines.push("");
          lines.push("> **Next Step:** Ask Claude to generate descriptions using the prompt. Parse `===PRODUCT_START===...===PRODUCT_END===` blocks and call `productscribe_apply_generated_content` for each product.");
        }

        if (output.has_more) {
          lines.push("", "---");
          lines.push(`*More products available. Call again with \`offset: ${output.next_offset}\` to process the next batch.*`);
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
