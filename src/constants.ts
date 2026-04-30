export const CHARACTER_LIMIT = 25000;
export const DEFAULT_PER_PAGE = 20;
export const MAX_PER_PAGE = 100;
export const WC_API_VERSION = "wc/v3";
export const META_DESCRIPTION_MAX_LENGTH = 160;
export const META_DESCRIPTION_MIN_LENGTH = 120;
export const SHORT_DESCRIPTION_MAX_LENGTH = 300;

export const SUPPORTED_LANGUAGES = [
  "es", "fr", "de", "it", "pt", "nl", "pl", "ru", "ja", "zh",
  "ar", "ko", "tr", "sv", "da", "fi", "nb", "cs", "hu", "ro",
] as const;

export const SEO_KEYWORD_DENSITY_TARGET = 0.02; // 2%
export const SEO_KEYWORD_DENSITY_MAX = 0.04;    // 4%
export const SEO_MIN_WORD_COUNT = 150;
export const SEO_OPTIMAL_WORD_COUNT = 300;

export const READABILITY_GRADE_LABELS: Record<string, string> = {
  "college-graduate": "Very difficult (Grade 16+)",
  "college": "Difficult (Grade 13–15)",
  "10th-12th": "Fairly difficult (Grade 10–12)",
  "8th-9th": "Standard (Grade 8–9)",
  "7th": "Fairly easy (Grade 7)",
  "6th": "Easy (Grade 6)",
  "5th": "Very easy (Grade 5)",
};
