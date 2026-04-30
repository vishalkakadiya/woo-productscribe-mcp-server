import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { WooCommerceClient, handleWooError } from "../services/woocommerce.js";
import { analyzeSeo, stripHtml, countWords } from "../utils/seo.js";
import { ResponseFormat } from "../utils/format.js";
import { BrandVoiceProfile } from "../types.js";

const BrandVoiceSchema = z.object({
  tone: z.array(z.string()).optional(),
  vocabulary_style: z.string().optional(),
  sentence_structure: z.string().optional(),
  avg_description_length: z.number().optional(),
  avg_short_description_length: z.number().optional(),
  common_phrases: z.array(z.string()).optional(),
  value_propositions: z.array(z.string()).optional(),
  formatting_patterns: z.array(z.string()).optional(),
}).optional().describe("Brand voice profile from productscribe_analyze_brand_voice");

const GenerateInputSchema = z.object({
  product_id: z.number().int().positive()
    .describe("WooCommerce product ID to generate content for"),
  brand_voice_guidelines: BrandVoiceSchema,
  target_keyword: z.string().max(100).optional()
    .describe("Primary SEO keyword to naturally weave into the description"),
  category_context: z.string().max(500).optional()
    .describe("Extra context about the category (e.g., 'outdoor camping gear for serious hikers')"),
  tone_override: z.string().max(200).optional()
    .describe("Override the tone (e.g., 'playful and fun', 'technical and precise')"),
  target_word_count: z.number().int().min(50).max(1000).default(250)
    .describe("Target word count for the long description (default: 250)"),
  apply_to_product: z.boolean().default(false)
    .describe("If true, immediately save the generated content to WooCommerce. Default: false (preview only)"),
  response_format: z.nativeEnum(ResponseFormat).default(ResponseFormat.MARKDOWN)
    .describe("Output format: 'markdown' for human-readable or 'json' for machine-readable"),
}).strict();

type GenerateInput = z.infer<typeof GenerateInputSchema>;

function buildGenerationPrompt(
  product: {
    name: string;
    sku: string;
    price: string;
    categories: Array<{ name: string }>;
    attributes: Array<{ name: string; options: string[] }>;
    current_description: string;
  },
  params: GenerateInput
): string {
  const voiceGuidelines = params.brand_voice_guidelines
    ? `
BRAND VOICE GUIDELINES (extracted from top-selling products):
- Tone: ${(params.brand_voice_guidelines as BrandVoiceProfile).tone?.join(", ") ?? "professional"}
- Vocabulary style: ${(params.brand_voice_guidelines as BrandVoiceProfile).vocabulary_style ?? "clear and accessible"}
- Sentence structure: ${(params.brand_voice_guidelines as BrandVoiceProfile).sentence_structure ?? "medium length"}
- Target description length: ~${params.target_word_count} words
- Common phrases to echo: ${(params.brand_voice_guidelines as BrandVoiceProfile).common_phrases?.slice(0, 5).join(", ") ?? "none specified"}
- Value propositions to address: ${(params.brand_voice_guidelines as BrandVoiceProfile).value_propositions?.slice(0, 3).join("; ") ?? "none specified"}
- Formatting: ${(params.brand_voice_guidelines as BrandVoiceProfile).formatting_patterns?.join(", ") ?? "standard HTML paragraphs"}`
    : "BRAND VOICE: Professional, clear, and customer-focused.";

  const attrs = product.attributes
    .map((a) => `  - ${a.name}: ${a.options.join(", ")}`)
    .join("\n");

  return `You are a professional eCommerce copywriter. Generate compelling product content for a WooCommerce store.

PRODUCT DETAILS:
- Name: ${product.name}
- SKU: ${product.sku || "N/A"}
- Price: ${product.price || "N/A"}
- Categories: ${product.categories.map((c) => c.name).join(", ") || "Uncategorized"}
- Attributes:
${attrs || "  None specified"}
- Current description (may be poor quality): ${product.current_description ? stripHtml(product.current_description).slice(0, 300) : "None"}

${voiceGuidelines}

${params.category_context ? `CATEGORY CONTEXT: ${params.category_context}` : ""}
${params.tone_override ? `TONE OVERRIDE: Use this tone instead of brand voice: ${params.tone_override}` : ""}
${params.target_keyword ? `PRIMARY SEO KEYWORD: Naturally include "${params.target_keyword}" — aim for ~2% keyword density without stuffing.` : ""}

OUTPUT REQUIREMENTS:
1. LONG DESCRIPTION (~${params.target_word_count} words):
   - Use proper HTML: <p> for paragraphs, <ul>/<li> for features/benefits, optionally <h3> for subheadings
   - Structure: Hook → Key Benefits → Features List → Use Cases → Call to Action
   - Focus on BENEFITS not just features
   - Do NOT include price, shipping info, or store-specific policies

2. SHORT DESCRIPTION (1–2 sentences, max 50 words):
   - Punchy, benefit-focused summary for the shop loop
   - Plain text or minimal HTML only

Format your response EXACTLY as:
===LONG_DESCRIPTION===
[HTML content here]
===SHORT_DESCRIPTION===
[Short text here]`;
}

function parseGeneratedContent(raw: string): { description: string; short_description: string } {
  const longMatch = raw.match(/===LONG_DESCRIPTION===([\s\S]*?)===SHORT_DESCRIPTION===/);
  const shortMatch = raw.match(/===SHORT_DESCRIPTION===([\s\S]*?)$/);

  return {
    description: longMatch ? longMatch[1].trim() : raw.trim(),
    short_description: shortMatch ? shortMatch[1].trim() : "",
  };
}

export function registerGenerateTool(server: McpServer, woo: WooCommerceClient): void {
  server.registerTool(
    "productscribe_generate_product_description",
    {
      title: "Generate Product Description",
      description: `Generate SEO-optimized product descriptions matching your store's brand voice for a specific WooCommerce product.

Fetches product data from WooCommerce, combines it with brand voice guidelines and optional SEO targets, then returns AI-ready content prompts structured for Claude to generate. Optionally saves the result directly to WooCommerce.

IMPORTANT: This tool prepares the generation context and returns a structured prompt. Claude (the AI running this MCP) then generates the actual content. No external AI API is needed.

Args:
  - product_id (number): WooCommerce product ID
  - brand_voice_guidelines (object, optional): Voice profile from productscribe_analyze_brand_voice
  - target_keyword (string, optional): Primary SEO keyword to include
  - category_context (string, optional): Extra context about the product category
  - tone_override (string, optional): Override brand voice tone
  - target_word_count (number): Long description word count target, 50–1000 (default: 250)
  - apply_to_product (boolean): Save to WooCommerce immediately (default: false — preview only)
  - response_format ('markdown'|'json'): Output format

Returns:
  {
    "product_id": number,
    "product_name": string,
    "generation_prompt": string,       // The prompt for Claude to generate content
    "content_guidelines": object,      // Summary of voice + SEO requirements
    "applied": boolean,                // Whether content was saved to WooCommerce
    "seo_preview": object              // SEO analysis if apply_to_product=true
  }

Examples:
  - "Generate description for product 42 matching brand voice" → product_id=42, brand_voice_guidelines=<voice_profile>
  - "Rewrite product 15 optimized for 'waterproof hiking boots'" → product_id=15, target_keyword='waterproof hiking boots'`,
      inputSchema: GenerateInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (params: GenerateInput) => {
      try {
        const product = await woo.getProduct(params.product_id);

        const prompt = buildGenerationPrompt(
          {
            name: product.name,
            sku: product.sku,
            price: product.price,
            categories: product.categories,
            attributes: product.attributes,
            current_description: product.description,
          },
          params
        );

        const contentGuidelines = {
          target_word_count: params.target_word_count,
          target_keyword: params.target_keyword ?? null,
          tone: params.tone_override
            ? [params.tone_override]
            : (params.brand_voice_guidelines as BrandVoiceProfile | undefined)?.tone ?? ["professional"],
          category_context: params.category_context ?? null,
          apply_immediately: params.apply_to_product,
        };

        if (!params.apply_to_product) {
          const output = {
            product_id: product.id,
            product_name: product.name,
            sku: product.sku,
            generation_prompt: prompt,
            content_guidelines: contentGuidelines,
            applied: false,
            instruction:
              "Pass the generation_prompt to Claude with the instruction: 'Generate the product content now using the prompt below.' Then use productscribe_optimize_for_seo on the result, and productscribe_apply_generated_content to save.",
          };

          if (params.response_format === ResponseFormat.JSON) {
            return {
              content: [{ type: "text" as const, text: JSON.stringify(output, null, 2) }],
              structuredContent: output,
            };
          }

          const lines = [
            `# Generate Description: ${product.name}`,
            "",
            `**Product ID:** ${product.id} | **SKU:** ${product.sku || "N/A"}`,
            `**Categories:** ${product.categories.map((c) => c.name).join(", ") || "None"}`,
            "",
            "## Content Guidelines",
            `- Target word count: ${params.target_word_count}`,
            `- Target keyword: ${params.target_keyword ?? "Not specified"}`,
            `- Tone: ${contentGuidelines.tone.join(", ")}`,
            params.category_context ? `- Category context: ${params.category_context}` : "",
            "",
            "## Generation Prompt",
            "```",
            prompt,
            "```",
            "",
            "> **Next Step:** Ask Claude to generate the description using the prompt above, then run `productscribe_optimize_for_seo` on the result.",
          ].filter((l) => l !== "");

          return {
            content: [{ type: "text" as const, text: lines.join("\n") }],
            structuredContent: output,
          };
        }

        // If apply_to_product=true, the prompt is returned with instruction for Claude to
        // generate AND the caller should then use the update tool. Since Claude is the agent
        // driving this MCP, we return the prompt with a clear instruction.
        const output = {
          product_id: product.id,
          product_name: product.name,
          sku: product.sku,
          generation_prompt: prompt,
          content_guidelines: contentGuidelines,
          applied: false,
          instruction:
            "GENERATE AND APPLY: Use the generation_prompt to create product content, then call productscribe_apply_generated_content with the result to save it to WooCommerce.",
        };

        return {
          content: [
            {
              type: "text" as const,
              text: [
                `# Generate & Apply: ${product.name}`,
                "",
                "**Mode:** Generate + Apply to WooCommerce",
                "",
                "## Generation Prompt",
                "```",
                prompt,
                "```",
                "",
                "**Instruction for Claude:** Generate the description using the prompt above, then call `productscribe_apply_generated_content` with the result.",
              ].join("\n"),
            },
          ],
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

  // Companion tool to apply generated content back to WooCommerce
  server.registerTool(
    "productscribe_apply_generated_content",
    {
      title: "Apply Generated Content to Product",
      description: `Save AI-generated product content (description and short description) to a WooCommerce product.

Use this after productscribe_generate_product_description to commit the content. Always preview before applying. Supports dry-run mode.

Args:
  - product_id (number): WooCommerce product ID to update
  - description (string): HTML long description to save
  - short_description (string): Short description (plain text or minimal HTML)
  - meta_description (string, optional): SEO meta description (saved to Yoast/RankMath meta)
  - dry_run (boolean): If true, validate without saving (default: false)

Returns:
  { "product_id": number, "updated": boolean, "seo_analysis": SeoAnalysis, "permalink": string }`,
      inputSchema: z.object({
        product_id: z.number().int().positive().describe("WooCommerce product ID"),
        description: z.string().min(10).describe("HTML long description"),
        short_description: z.string().min(5).describe("Short description"),
        meta_description: z.string().max(160).optional().describe("SEO meta description (max 160 chars)"),
        target_keyword: z.string().optional().describe("Keyword for SEO analysis"),
        dry_run: z.boolean().default(false).describe("Validate without saving to WooCommerce"),
      }).strict(),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (params) => {
      try {
        const seoAnalysis = analyzeSeo(
          params.description,
          params.target_keyword ?? "",
          params.meta_description
        );

        if (params.dry_run) {
          return {
            content: [
              {
                type: "text" as const,
                text: [
                  `# Dry Run: Content Validation for Product ${params.product_id}`,
                  "",
                  `**Word count:** ${seoAnalysis.word_count}`,
                  `**SEO score:** ${seoAnalysis.score}/100`,
                  `**Readability:** ${seoAnalysis.readability_label}`,
                  seoAnalysis.issues.length > 0
                    ? `\n**Issues:**\n${seoAnalysis.issues.map((i) => `- ${i.severity.toUpperCase()}: ${i.message}`).join("\n")}`
                    : "\n✅ No SEO issues found",
                  "",
                  "*Dry run — no changes saved. Remove dry_run=true to apply.*",
                ].join("\n"),
              },
            ],
            structuredContent: { product_id: params.product_id, updated: false, seo_analysis: seoAnalysis, dry_run: true },
          };
        }

        const metaData: Array<{ key: string; value: string }> = [];
        if (params.meta_description) {
          metaData.push({ key: "_yoast_wpseo_metadesc", value: params.meta_description });
          metaData.push({ key: "rank_math_description", value: params.meta_description });
        }

        const updated = await woo.updateProduct(params.product_id, {
          description: params.description,
          short_description: params.short_description,
          ...(metaData.length > 0 ? { meta_data: metaData } : {}),
        });

        const output = {
          product_id: updated.id,
          product_name: updated.name,
          updated: true,
          seo_analysis: seoAnalysis,
          permalink: updated.permalink,
        };

        return {
          content: [
            {
              type: "text" as const,
              text: [
                `# ✅ Content Applied: ${updated.name}`,
                "",
                `**Product ID:** ${updated.id} | **URL:** ${updated.permalink}`,
                `**SEO Score:** ${seoAnalysis.score}/100 | **Words:** ${seoAnalysis.word_count} | **Readability:** ${seoAnalysis.readability_label}`,
                seoAnalysis.suggestions.length > 0
                  ? `\n**Suggestions:**\n${seoAnalysis.suggestions.map((s) => `- ${s}`).join("\n")}`
                  : "",
              ].join("\n"),
            },
          ],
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
