import {
  SEO_KEYWORD_DENSITY_TARGET,
  SEO_KEYWORD_DENSITY_MAX,
  SEO_MIN_WORD_COUNT,
  SEO_OPTIMAL_WORD_COUNT,
  META_DESCRIPTION_MAX_LENGTH,
  META_DESCRIPTION_MIN_LENGTH,
} from "../constants.js";
import { SeoAnalysis, SeoIssue } from "../types.js";

export function stripHtml(html: string): string {
  return html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

export function countWords(text: string): number {
  return stripHtml(text)
    .split(/\s+/)
    .filter((w) => w.length > 0).length;
}

export function calculateKeywordDensity(text: string, keyword: string): number {
  const plain = stripHtml(text).toLowerCase();
  const words = plain.split(/\s+/).filter((w) => w.length > 0);
  if (words.length === 0) return 0;
  const kw = keyword.toLowerCase();
  const matches = words.filter((w) => w.includes(kw)).length;
  return matches / words.length;
}

export function computeReadabilityScore(text: string): {
  score: number;
  label: string;
} {
  const plain = stripHtml(text);
  const sentences = plain
    .split(/[.!?]+/)
    .filter((s) => s.trim().length > 0);
  const words = plain.split(/\s+/).filter((w) => w.length > 0);
  const syllables = words.reduce((acc, word) => acc + countSyllables(word), 0);

  if (sentences.length === 0 || words.length === 0) {
    return { score: 0, label: "No content" };
  }

  // Flesch Reading Ease
  const fre =
    206.835 -
    1.015 * (words.length / sentences.length) -
    84.6 * (syllables / words.length);

  const clamped = Math.max(0, Math.min(100, fre));

  let label: string;
  if (clamped >= 90) label = "Very easy (Grade 5)";
  else if (clamped >= 80) label = "Easy (Grade 6)";
  else if (clamped >= 70) label = "Fairly easy (Grade 7)";
  else if (clamped >= 60) label = "Standard (Grade 8–9)";
  else if (clamped >= 50) label = "Fairly difficult (Grade 10–12)";
  else if (clamped >= 30) label = "Difficult (Grade 13–15)";
  else label = "Very difficult (Grade 16+)";

  return { score: Math.round(clamped), label };
}

function countSyllables(word: string): number {
  const cleaned = word.toLowerCase().replace(/[^a-z]/g, "");
  if (cleaned.length <= 3) return 1;
  const matches = cleaned.match(/[aeiouy]+/g);
  return matches ? matches.length : 1;
}

export function analyzeSeo(
  description: string,
  keyword: string,
  metaDescription?: string
): SeoAnalysis {
  const issues: SeoIssue[] = [];
  const suggestions: string[] = [];
  let score = 100;

  const wordCount = countWords(description);
  const density = keyword
    ? calculateKeywordDensity(description, keyword)
    : 0;
  const { score: readScore, label: readLabel } =
    computeReadabilityScore(description);

  // Word count checks
  if (wordCount < SEO_MIN_WORD_COUNT) {
    issues.push({
      type: "word_count",
      severity: "critical",
      message: `Description too short: ${wordCount} words (minimum: ${SEO_MIN_WORD_COUNT})`,
    });
    score -= 25;
    suggestions.push(
      `Expand description to at least ${SEO_MIN_WORD_COUNT} words. Aim for ${SEO_OPTIMAL_WORD_COUNT}+ for best SEO.`
    );
  } else if (wordCount < SEO_OPTIMAL_WORD_COUNT) {
    issues.push({
      type: "word_count",
      severity: "warning",
      message: `Description could be longer: ${wordCount} words (optimal: ${SEO_OPTIMAL_WORD_COUNT}+)`,
    });
    score -= 10;
    suggestions.push(
      `Consider expanding to ${SEO_OPTIMAL_WORD_COUNT}+ words with more product details, use cases, or benefits.`
    );
  }

  // Keyword density checks
  if (keyword) {
    if (density === 0) {
      issues.push({
        type: "keyword_missing",
        severity: "critical",
        message: `Target keyword "${keyword}" not found in description`,
      });
      score -= 30;
      suggestions.push(
        `Include the keyword "${keyword}" naturally in your description, especially in the first 100 words.`
      );
    } else if (density < SEO_KEYWORD_DENSITY_TARGET) {
      issues.push({
        type: "keyword_density_low",
        severity: "warning",
        message: `Keyword density too low: ${(density * 100).toFixed(1)}% (target: ${SEO_KEYWORD_DENSITY_TARGET * 100}%)`,
      });
      score -= 10;
      suggestions.push(
        `Use "${keyword}" a few more times naturally throughout the description.`
      );
    } else if (density > SEO_KEYWORD_DENSITY_MAX) {
      issues.push({
        type: "keyword_stuffing",
        severity: "warning",
        message: `Keyword density too high: ${(density * 100).toFixed(1)}% (max: ${SEO_KEYWORD_DENSITY_MAX * 100}%). Risk of keyword stuffing.`,
      });
      score -= 15;
      suggestions.push(
        `Reduce keyword repetitions. Use synonyms or related phrases to maintain naturalness.`
      );
    }
  }

  // Readability
  if (readScore < 40) {
    issues.push({
      type: "readability",
      severity: "warning",
      message: `Readability score is low: ${readScore}/100 (${readLabel})`,
    });
    score -= 10;
    suggestions.push(
      "Simplify sentences and use shorter words. Aim for a reading ease score above 60."
    );
  }

  // Meta description
  if (metaDescription !== undefined) {
    const metaLen = metaDescription.length;
    if (metaLen === 0) {
      issues.push({
        type: "meta_missing",
        severity: "critical",
        message: "Meta description is missing",
      });
      score -= 20;
      suggestions.push(
        `Add a meta description between ${META_DESCRIPTION_MIN_LENGTH}–${META_DESCRIPTION_MAX_LENGTH} characters.`
      );
    } else if (metaLen < META_DESCRIPTION_MIN_LENGTH) {
      issues.push({
        type: "meta_short",
        severity: "warning",
        message: `Meta description too short: ${metaLen} chars (min: ${META_DESCRIPTION_MIN_LENGTH})`,
      });
      score -= 8;
    } else if (metaLen > META_DESCRIPTION_MAX_LENGTH) {
      issues.push({
        type: "meta_long",
        severity: "warning",
        message: `Meta description too long: ${metaLen} chars (max: ${META_DESCRIPTION_MAX_LENGTH}, will be cut off in SERPs)`,
      });
      score -= 5;
      suggestions.push(
        `Shorten meta description to ${META_DESCRIPTION_MAX_LENGTH} characters or fewer.`
      );
    }
  }

  // HTML tags check — descriptions should have some structure
  if (description.length > 0 && !/<[ph1-6li]/i.test(description)) {
    issues.push({
      type: "no_html_structure",
      severity: "info",
      message: "Description lacks HTML formatting (no headings, paragraphs, or lists)",
    });
    suggestions.push(
      "Add HTML structure: use <p> tags for paragraphs, <ul>/<li> for features, and consider a <h3> subheading."
    );
  }

  return {
    score: Math.max(0, score),
    word_count: wordCount,
    keyword_density: parseFloat((density * 100).toFixed(2)),
    readability_score: readScore,
    readability_label: readLabel,
    issues,
    suggestions,
  };
}

export function extractMetaDescription(product: {
  meta_data?: Array<{ key: string; value: string }>;
}): string {
  const yoastMeta = product.meta_data?.find(
    (m) => m.key === "_yoast_wpseo_metadesc"
  );
  if (yoastMeta) return String(yoastMeta.value);

  const rankMath = product.meta_data?.find(
    (m) => m.key === "rank_math_description"
  );
  if (rankMath) return String(rankMath.value);

  return "";
}
