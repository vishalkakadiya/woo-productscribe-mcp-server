import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { WooCommerceClient, handleWooError } from "../services/woocommerce.js";
import { stripHtml, countWords } from "../utils/seo.js";
import { ResponseFormat } from "../utils/format.js";
import { BrandVoiceProfile, WooProduct } from "../types.js";

const AnalyzeVoiceInputSchema = z.object({
  sample_size: z.number().int().min(5).max(50).default(20)
    .describe("Number of top-selling products to sample for voice analysis (5–50, default: 20)"),
  source: z.enum(["top_selling", "top_rated", "both"]).default("top_selling")
    .describe("Which products to use as voice samples: top_selling, top_rated, or both"),
  category_id: z.number().int().positive().optional()
    .describe("Restrict voice analysis to a specific category ID"),
  response_format: z.nativeEnum(ResponseFormat).default(ResponseFormat.MARKDOWN)
    .describe("Output format: 'markdown' for human-readable or 'json' for machine-readable"),
}).strict();

type AnalyzeVoiceInput = z.infer<typeof AnalyzeVoiceInputSchema>;

function extractVoiceProfile(products: WooProduct[]): BrandVoiceProfile {
  const validProducts = products.filter(
    (p) => p.description && p.description.trim().length > 100
  );

  if (validProducts.length === 0) {
    return {
      tone: ["neutral"],
      vocabulary_style: "No sufficient product descriptions found for analysis",
      sentence_structure: "N/A",
      avg_description_length: 0,
      avg_short_description_length: 0,
      common_phrases: [],
      value_propositions: [],
      formatting_patterns: [],
      sample_descriptions: [],
    };
  }

  const descriptions = validProducts.map((p) => stripHtml(p.description));
  const shortDescs = validProducts
    .filter((p) => p.short_description)
    .map((p) => stripHtml(p.short_description));

  const avgDescLen = Math.round(
    descriptions.reduce((acc, d) => acc + countWords(d), 0) / descriptions.length
  );
  const avgShortLen =
    shortDescs.length > 0
      ? Math.round(shortDescs.reduce((acc, d) => acc + countWords(d), 0) / shortDescs.length)
      : 0;

  // Tone heuristics
  const tone: string[] = [];
  const allText = descriptions.join(" ").toLowerCase();

  if (/\b(you|your|you'll|you're)\b/.test(allText)) tone.push("conversational / customer-focused");
  if (/\b(premium|luxury|exclusive|finest|superior)\b/.test(allText)) tone.push("premium / aspirational");
  if (/\b(eco|sustainable|organic|natural|green)\b/.test(allText)) tone.push("eco-conscious");
  if (/\b(trusted|proven|guaranteed|reliable|durable)\b/.test(allText)) tone.push("trustworthy / authoritative");
  if (/\b(fun|playful|exciting|amazing|awesome)\b/.test(allText)) tone.push("enthusiastic / upbeat");
  if (/\b(professional|technical|precision|engineered)\b/.test(allText)) tone.push("technical / professional");
  if (tone.length === 0) tone.push("neutral / informational");

  // Sentence structure
  const avgSentenceLen =
    descriptions
      .flatMap((d) => d.split(/[.!?]+/).filter((s) => s.trim().length > 5))
      .reduce((acc, s) => acc + s.split(/\s+/).length, 0) /
    Math.max(
      1,
      descriptions.flatMap((d) => d.split(/[.!?]+/).filter((s) => s.trim().length > 5)).length
    );

  const sentenceStructure =
    avgSentenceLen < 12
      ? "Short, punchy sentences (avg < 12 words) — scannable and direct"
      : avgSentenceLen < 20
        ? "Medium-length sentences (avg 12–20 words) — balanced and readable"
        : "Longer, descriptive sentences (avg > 20 words) — detailed and comprehensive";

  // Common meaningful phrases (bigrams)
  const wordFreq: Record<string, number> = {};
  descriptions.forEach((desc) => {
    const words = desc.toLowerCase().split(/\s+/).filter((w) => w.length > 4);
    for (let i = 0; i < words.length - 1; i++) {
      const bigram = `${words[i]} ${words[i + 1]}`;
      wordFreq[bigram] = (wordFreq[bigram] ?? 0) + 1;
    }
  });

  const commonPhrases = Object.entries(wordFreq)
    .filter(([, count]) => count >= 2)
    .sort(([, a], [, b]) => b - a)
    .slice(0, 10)
    .map(([phrase]) => phrase);

  // Value propositions — sentences with strong benefit language
  const benefitRegex =
    /[^.!?]*\b(benefit|feature|advantage|perfect for|ideal for|designed to|helps you|makes it easy|ensures|provides|delivers)\b[^.!?]*/gi;
  const valuePropositions: string[] = [];
  for (const desc of descriptions.slice(0, 5)) {
    const matches = desc.match(benefitRegex);
    if (matches) valuePropositions.push(...matches.map((m) => m.trim()).slice(0, 2));
    if (valuePropositions.length >= 6) break;
  }

  // Formatting patterns
  const formattingPatterns: string[] = [];
  const rawDescriptions = validProducts.map((p) => p.description);
  if (rawDescriptions.some((d) => /<ul|<ol/i.test(d))) formattingPatterns.push("Uses bullet/numbered lists");
  if (rawDescriptions.some((d) => /<h[2-4]/i.test(d))) formattingPatterns.push("Uses subheadings");
  if (rawDescriptions.some((d) => /<strong|<b>/i.test(d))) formattingPatterns.push("Uses bold text for emphasis");
  if (rawDescriptions.some((d) => /<table/i.test(d))) formattingPatterns.push("Uses tables for specifications");
  if (rawDescriptions.every((d) => !/<[^>]+>/.test(d))) formattingPatterns.push("Plain text only (no HTML)");

  // Sample descriptions (first 3, truncated)
  const sampleDescriptions = descriptions
    .slice(0, 3)
    .map((d) => (d.length > 300 ? d.slice(0, 300) + "..." : d));

  return {
    tone,
    vocabulary_style:
      allText.split(/\s+/).filter((w) => w.length > 8).length / allText.split(/\s+/).length > 0.2
        ? "Advanced vocabulary — uses technical/specialized terminology"
        : "Accessible vocabulary — prefers common, clear language",
    sentence_structure: sentenceStructure,
    avg_description_length: avgDescLen,
    avg_short_description_length: avgShortLen,
    common_phrases: commonPhrases,
    value_propositions: valuePropositions.slice(0, 6),
    formatting_patterns: formattingPatterns,
    sample_descriptions: sampleDescriptions,
  };
}

export function registerAnalyzeBrandVoiceTool(server: McpServer, woo: WooCommerceClient): void {
  server.registerTool(
    "productscribe_analyze_brand_voice",
    {
      title: "Analyze Brand Voice",
      description: `Sample top-performing WooCommerce products to extract your store's brand voice guidelines.

Analyzes tone, vocabulary style, sentence structure, common phrases, value propositions, and formatting patterns from your best products. The returned voice profile can be passed directly to generate_product_description to ensure new content matches your brand.

Args:
  - sample_size (number): Products to sample, 5–50 (default: 20)
  - source ('top_selling'|'top_rated'|'both'): Which products define your brand voice (default: 'top_selling')
  - category_id (number, optional): Restrict to a specific category's voice
  - response_format ('markdown'|'json'): Output format (default: 'markdown')

Returns (JSON schema):
  {
    "sampled_products": number,
    "voice_profile": {
      "tone": string[],
      "vocabulary_style": string,
      "sentence_structure": string,
      "avg_description_length": number,
      "avg_short_description_length": number,
      "common_phrases": string[],
      "value_propositions": string[],
      "formatting_patterns": string[],
      "sample_descriptions": string[]
    }
  }

Examples:
  - "Extract my brand voice before rewriting new products" → analyze_brand_voice with source='top_selling'
  - "Get category-specific voice for Electronics" → analyze with category_id=5
  - Use the returned profile as the brand_voice_guidelines input in generate_product_description`,
      inputSchema: AnalyzeVoiceInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (params: AnalyzeVoiceInput) => {
      try {
        let products: WooProduct[] = [];

        if (params.category_id) {
          const { products: catProducts } = await woo.getProductsByCategory(
            params.category_id,
            1,
            params.sample_size
          );
          products = catProducts;
        } else if (params.source === "both") {
          const half = Math.ceil(params.sample_size / 2);
          const [selling, rated] = await Promise.all([
            woo.getTopSellingProducts(half),
            woo.getTopRatedProducts(half),
          ]);
          const seen = new Set<number>();
          for (const p of [...selling, ...rated]) {
            if (!seen.has(p.id)) {
              seen.add(p.id);
              products.push(p);
            }
          }
        } else if (params.source === "top_rated") {
          products = await woo.getTopRatedProducts(params.sample_size);
        } else {
          products = await woo.getTopSellingProducts(params.sample_size);
        }

        const voiceProfile = extractVoiceProfile(products);

        const output = {
          sampled_products: products.length,
          voice_profile: voiceProfile,
        };

        if (params.response_format === ResponseFormat.JSON) {
          return {
            content: [{ type: "text" as const, text: JSON.stringify(output, null, 2) }],
            structuredContent: output,
          };
        }

        const lines = [
          "# Brand Voice Analysis",
          "",
          `**Products sampled:** ${products.length} | **Source:** ${params.source}`,
          "",
          "## Tone",
          voiceProfile.tone.map((t) => `- ${t}`).join("\n"),
          "",
          "## Vocabulary Style",
          voiceProfile.vocabulary_style,
          "",
          "## Sentence Structure",
          voiceProfile.sentence_structure,
          "",
          "## Content Length",
          `- **Avg description:** ~${voiceProfile.avg_description_length} words`,
          `- **Avg short description:** ~${voiceProfile.avg_short_description_length} words`,
          "",
          "## Formatting Patterns",
          voiceProfile.formatting_patterns.length > 0
            ? voiceProfile.formatting_patterns.map((f) => `- ${f}`).join("\n")
            : "- No consistent formatting detected",
          "",
          "## Common Phrases",
          voiceProfile.common_phrases.length > 0
            ? voiceProfile.common_phrases.map((p) => `- "${p}"`).join("\n")
            : "- None identified",
          "",
          "## Value Propositions Found",
          voiceProfile.value_propositions.length > 0
            ? voiceProfile.value_propositions.map((v) => `- ${v}`).join("\n")
            : "- None detected — consider adding explicit benefit statements",
          "",
          "## Sample Descriptions (Truncated)",
          ...voiceProfile.sample_descriptions.map((d, i) => [`### Sample ${i + 1}`, d, ""].flat()),
          "---",
          "*Use the voice profile JSON from this analysis as `brand_voice_guidelines` in `productscribe_generate_product_description`.*",
        ];

        return {
          content: [{ type: "text" as const, text: lines.flat().join("\n") }],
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
