import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { WooCommerceClient, handleWooError } from "../services/woocommerce.js";
import { stripHtml, extractMetaDescription } from "../utils/seo.js";
import { ResponseFormat } from "../utils/format.js";
import { SUPPORTED_LANGUAGES } from "../constants.js";

const LANGUAGE_NAMES: Record<string, string> = {
  es: "Spanish", fr: "French", de: "German", it: "Italian", pt: "Portuguese",
  nl: "Dutch", pl: "Polish", ru: "Russian", ja: "Japanese", zh: "Chinese (Simplified)",
  ar: "Arabic", ko: "Korean", tr: "Turkish", sv: "Swedish", da: "Danish",
  fi: "Finnish", nb: "Norwegian", cs: "Czech", hu: "Hungarian", ro: "Romanian",
};

const TranslateInputSchema = z.object({
  product_id: z.number().int().positive()
    .describe("WooCommerce product ID to translate"),
  target_languages: z.array(z.enum(SUPPORTED_LANGUAGES)).min(1).max(5)
    .describe(`Target languages (1–5). Supported: ${SUPPORTED_LANGUAGES.join(", ")}`),
  include_meta_description: z.boolean().default(true)
    .describe("Also translate the meta description if present"),
  preserve_html: z.boolean().default(true)
    .describe("Preserve HTML tags in translation (recommended for WooCommerce)"),
  localization_notes: z.string().max(500).optional()
    .describe("Country-specific notes (e.g., 'French for Quebec market, use informal vous')"),
  response_format: z.nativeEnum(ResponseFormat).default(ResponseFormat.MARKDOWN)
    .describe("Output format: 'markdown' for human-readable or 'json' for machine-readable"),
}).strict();

type TranslateInput = z.infer<typeof TranslateInputSchema>;

function buildTranslationPrompt(
  product: {
    name: string;
    description: string;
    short_description: string;
    meta_description: string;
  },
  languages: string[],
  params: TranslateInput
): string {
  const htmlNote = params.preserve_html
    ? "IMPORTANT: Preserve all HTML tags exactly (<p>, <ul>, <li>, <strong>, <h3>, etc.) — only translate the text content within tags."
    : "Translate as plain text, removing HTML tags.";

  const languageList = languages
    .map((lang) => `- ${lang}: ${LANGUAGE_NAMES[lang] ?? lang}`)
    .join("\n");

  return `You are a professional eCommerce translator specializing in product content localization.

PRODUCT: "${product.name}"

SOURCE CONTENT (English):
--- LONG DESCRIPTION ---
${product.description ? stripHtml(product.description).slice(0, 1500) : "No description"}

--- SHORT DESCRIPTION ---
${stripHtml(product.short_description).slice(0, 300) || "No short description"}

${params.include_meta_description && product.meta_description ? `--- META DESCRIPTION ---\n${product.meta_description}` : ""}

TARGET LANGUAGES:
${languageList}

TRANSLATION REQUIREMENTS:
1. ${htmlNote}
2. Adapt idioms and expressions for the target market — don't translate literally
3. Maintain the same persuasive tone and benefit-focused language
4. Keep product names, brand names, SKUs, and measurements in their original form (or use local conventions for units)
5. Ensure the short description stays under 50 words in the target language
6. Meta description must stay under 160 characters in the target language
${params.localization_notes ? `7. Localization notes: ${params.localization_notes}` : ""}

FORMAT YOUR RESPONSE EXACTLY (repeat for each language):
===TRANSLATION_START===
LANGUAGE: [language_code]
LONG_DESCRIPTION:
[translated HTML/text]
SHORT_DESCRIPTION:
[translated short description]
META_DESCRIPTION:
[translated meta, max 160 chars, or NONE if not applicable]
===TRANSLATION_END===`;
}

function parseTranslations(
  raw: string,
  languages: string[]
): Record<string, { long_description: string; short_description: string; meta_description: string }> {
  const result: Record<string, { long_description: string; short_description: string; meta_description: string }> = {};

  const blocks = raw.match(/===TRANSLATION_START===([\s\S]*?)===TRANSLATION_END===/g) ?? [];
  for (const block of blocks) {
    const langMatch = block.match(/LANGUAGE:\s*(\w+)/);
    const longMatch = block.match(/LONG_DESCRIPTION:\n([\s\S]*?)(?=SHORT_DESCRIPTION:|$)/);
    const shortMatch = block.match(/SHORT_DESCRIPTION:\n([\s\S]*?)(?=META_DESCRIPTION:|$)/);
    const metaMatch = block.match(/META_DESCRIPTION:\n([\s\S]*?)(?====TRANSLATION_END===|$)/);

    if (langMatch) {
      const lang = langMatch[1].toLowerCase();
      if (languages.includes(lang)) {
        result[lang] = {
          long_description: longMatch ? longMatch[1].trim() : "",
          short_description: shortMatch ? shortMatch[1].trim() : "",
          meta_description: metaMatch
            ? metaMatch[1].trim() === "NONE" ? "" : metaMatch[1].trim().slice(0, 160)
            : "",
        };
      }
    }
  }

  return result;
}

export function registerTranslateTool(server: McpServer, woo: WooCommerceClient): void {
  server.registerTool(
    "productscribe_translate_product_content",
    {
      title: "Translate Product Content",
      description: `Translate WooCommerce product descriptions and meta content into multiple languages simultaneously.

Fetches product content, builds a professional translation prompt for Claude, and returns the translated content for review. Supports up to 5 target languages per call, HTML preservation, and localization notes for regional markets.

Args:
  - product_id (number): WooCommerce product ID
  - target_languages (string[]): Language codes, 1–5 (es, fr, de, it, pt, nl, pl, ru, ja, zh, ar, ko, tr, sv, da, fi, nb, cs, hu, ro)
  - include_meta_description (boolean): Also translate meta description (default: true)
  - preserve_html (boolean): Keep HTML tags in translation (default: true — recommended for WooCommerce)
  - localization_notes (string, optional): Regional/dialect guidance
  - response_format ('markdown'|'json'): Output format

Returns:
  {
    "product_id": number,
    "product_name": string,
    "source_language": "en",
    "target_languages": string[],
    "translation_prompt": string,
    "parsed_translations": { [lang_code]: { "long_description": string, "short_description": string, "meta_description": string } }
  }

Examples:
  - "Translate product 42 to Spanish and French" → product_id=42, target_languages=['es','fr']
  - "Translate for Quebec market in French" → target_languages=['fr'], localization_notes='Quebec market, informal tone'`,
      inputSchema: TranslateInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (params: TranslateInput) => {
      try {
        const product = await woo.getProduct(params.product_id);
        const metaDescription = extractMetaDescription(product);

        const translationPrompt = buildTranslationPrompt(
          {
            name: product.name,
            description: product.description,
            short_description: product.short_description,
            meta_description: metaDescription,
          },
          params.target_languages as string[],
          params
        );

        const output = {
          product_id: product.id,
          product_name: product.name,
          source_language: "en",
          target_languages: params.target_languages,
          language_names: Object.fromEntries(
            params.target_languages.map((l) => [l, LANGUAGE_NAMES[l] ?? l])
          ),
          translation_prompt: translationPrompt,
          parsed_translations: {} as Record<string, unknown>,
          instruction:
            "Ask Claude to perform the translation using the translation_prompt. Then parse the ===TRANSLATION_START/END=== blocks and call productscribe_apply_generated_content for each language's translated content.",
        };

        if (params.response_format === ResponseFormat.JSON) {
          return {
            content: [{ type: "text" as const, text: JSON.stringify(output, null, 2) }],
            structuredContent: output,
          };
        }

        const langNames = params.target_languages
          .map((l) => `${LANGUAGE_NAMES[l] ?? l} (${l})`)
          .join(", ");

        const lines = [
          `# Translate: ${product.name}`,
          "",
          `**Product ID:** ${product.id} | **Source:** English`,
          `**Target Languages:** ${langNames}`,
          `**HTML Preservation:** ${params.preserve_html ? "Yes" : "No"}`,
          params.localization_notes ? `**Localization Notes:** ${params.localization_notes}` : "",
          "",
          "## Source Content Preview",
          `**Long description:** ${stripHtml(product.description).slice(0, 200)}${product.description.length > 200 ? "..." : ""}`,
          `**Short description:** ${stripHtml(product.short_description).slice(0, 100)}`,
          metaDescription ? `**Meta description:** ${metaDescription}` : "",
          "",
          "## Translation Prompt for Claude",
          "```",
          translationPrompt,
          "```",
          "",
          "> **Next Step:** Ask Claude to translate using the prompt above. Parse `===TRANSLATION_START/END===` blocks and use `productscribe_apply_generated_content` for each language (product_id remains the same; use a multilingual plugin like WPML or Polylang to map language variants).",
        ].filter((l) => l !== "");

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
