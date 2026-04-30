import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { WooCommerceClient, handleWooError } from "../services/woocommerce.js";
import { analyzeSeo, stripHtml, extractMetaDescription } from "../utils/seo.js";
import { ResponseFormat, severityBadge } from "../utils/format.js";

const OptimizeSeoInputSchema = z.object({
  product_id: z.number().int().positive()
    .describe("WooCommerce product ID to optimize"),
  target_keyword: z.string().min(2).max(150)
    .describe("Primary SEO keyword to optimize for (e.g., 'waterproof hiking boots')"),
  secondary_keywords: z.array(z.string().max(100)).max(5).default([])
    .describe("Up to 5 secondary/LSI keywords to include naturally"),
  response_format: z.nativeEnum(ResponseFormat).default(ResponseFormat.MARKDOWN)
    .describe("Output format: 'markdown' for human-readable or 'json' for machine-readable"),
}).strict();

type OptimizeSeoInput = z.infer<typeof OptimizeSeoInputSchema>;

function buildSeoOptimizationPrompt(
  productName: string,
  currentDescription: string,
  currentShortDesc: string,
  targetKeyword: string,
  secondaryKeywords: string[]
): string {
  const plainDesc = stripHtml(currentDescription);

  return `You are an SEO expert and WooCommerce copywriter. Rewrite the following product content to be fully optimized for SEO while remaining natural and customer-focused.

PRODUCT: ${productName}
PRIMARY KEYWORD: "${targetKeyword}"
SECONDARY KEYWORDS: ${secondaryKeywords.length > 0 ? secondaryKeywords.join(", ") : "None"}

CURRENT DESCRIPTION:
${plainDesc.slice(0, 1500)}

CURRENT SHORT DESCRIPTION:
${stripHtml(currentShortDesc).slice(0, 300)}

SEO OPTIMIZATION REQUIREMENTS:
1. Include the primary keyword "${targetKeyword}" naturally — aim for 2% density (approx 1 occurrence per 50 words)
2. Include the primary keyword in the first paragraph
3. Use secondary keywords naturally throughout
4. Structure with HTML: <h3> heading containing primary keyword, <p> paragraphs, <ul>/<li> for features
5. Maintain approximately the same word count as the original (or improve it to 200+ words)
6. Write at a Grade 8–9 reading level (Flesch score 60–70)
7. Every sentence must have a clear purpose — cut filler
8. End with a soft call-to-action or benefit statement

FORMAT YOUR RESPONSE EXACTLY AS:
===OPTIMIZED_DESCRIPTION===
[Full HTML optimized description]
===OPTIMIZED_SHORT_DESCRIPTION===
[50-word max optimized short description]
===SEO_IMPROVEMENTS===
[Bullet list of specific changes made and why]`;
}

export function registerSeoOptimizeTool(server: McpServer, woo: WooCommerceClient): void {
  server.registerTool(
    "productscribe_optimize_for_seo",
    {
      title: "Optimize Product Content for SEO",
      description: `Analyze a WooCommerce product's current content and return an SEO optimization prompt with scoring and improvement suggestions.

Fetches the product, scores its current SEO health, and builds a structured rewrite prompt for Claude to execute. Returns the current score, issues, and the optimization prompt.

Args:
  - product_id (number): WooCommerce product ID
  - target_keyword (string): Primary SEO keyword (required)
  - secondary_keywords (string[], optional): Up to 5 LSI/secondary keywords
  - response_format ('markdown'|'json'): Output format

Returns:
  {
    "product_id": number,
    "product_name": string,
    "current_seo": {
      "score": number,                  // 0–100 SEO score
      "word_count": number,
      "keyword_density": number,        // Percentage (e.g., 1.8 = 1.8%)
      "readability_score": number,
      "readability_label": string,
      "issues": [{ "type": string, "severity": string, "message": string }],
      "suggestions": string[]
    },
    "optimization_prompt": string,      // Prompt for Claude to rewrite the content
    "meta_description_current": string
  }

Examples:
  - "Score and optimize product 42 for 'organic cotton t-shirt'" → product_id=42, target_keyword='organic cotton t-shirt'
  - "Full SEO rewrite with secondary keywords" → include secondary_keywords=['eco-friendly shirt', 'sustainable clothing']`,
      inputSchema: OptimizeSeoInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (params: OptimizeSeoInput) => {
      try {
        const product = await woo.getProduct(params.product_id);
        const metaDesc = extractMetaDescription(product);
        const seoAnalysis = analyzeSeo(product.description, params.target_keyword, metaDesc);

        const optimizationPrompt = buildSeoOptimizationPrompt(
          product.name,
          product.description,
          product.short_description,
          params.target_keyword,
          params.secondary_keywords
        );

        const output = {
          product_id: product.id,
          product_name: product.name,
          sku: product.sku,
          target_keyword: params.target_keyword,
          secondary_keywords: params.secondary_keywords,
          current_seo: seoAnalysis,
          optimization_prompt: optimizationPrompt,
          meta_description_current: metaDesc || null,
        };

        if (params.response_format === ResponseFormat.JSON) {
          return {
            content: [{ type: "text" as const, text: JSON.stringify(output, null, 2) }],
            structuredContent: output,
          };
        }

        const scoreEmoji = seoAnalysis.score >= 80 ? "🟢" : seoAnalysis.score >= 50 ? "🟡" : "🔴";

        const lines = [
          `# SEO Analysis: ${product.name}`,
          "",
          `${scoreEmoji} **Current SEO Score: ${seoAnalysis.score}/100**`,
          "",
          "## Current Metrics",
          `| Metric | Value |`,
          `|--------|-------|`,
          `| Word count | ${seoAnalysis.word_count} |`,
          `| Keyword density | ${seoAnalysis.keyword_density}% (target: 2%) |`,
          `| Readability | ${seoAnalysis.readability_score}/100 — ${seoAnalysis.readability_label} |`,
          `| Meta description | ${metaDesc ? `✅ ${metaDesc.length} chars` : "❌ Missing"} |`,
          "",
        ];

        if (seoAnalysis.issues.length > 0) {
          lines.push("## Issues Found");
          for (const issue of seoAnalysis.issues) {
            lines.push(`- ${severityBadge(issue.severity)}: ${issue.message}`);
          }
          lines.push("");
        }

        if (seoAnalysis.suggestions.length > 0) {
          lines.push("## Improvement Suggestions");
          seoAnalysis.suggestions.forEach((s, i) => lines.push(`${i + 1}. ${s}`));
          lines.push("");
        }

        lines.push("## Optimization Prompt for Claude");
        lines.push("```");
        lines.push(optimizationPrompt);
        lines.push("```");
        lines.push("");
        lines.push("> **Next Step:** Ask Claude to rewrite using the prompt above, then call `productscribe_apply_generated_content` to save the result.");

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
