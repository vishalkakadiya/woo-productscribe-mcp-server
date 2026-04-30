export interface WooProduct {
  id: number;
  name: string;
  slug: string;
  permalink: string;
  status: string;
  description: string;
  short_description: string;
  sku: string;
  price: string;
  regular_price: string;
  categories: WooCategory[];
  tags: WooTag[];
  images: WooImage[];
  attributes: WooAttribute[];
  meta_data: WooMeta[];
  total_sales: number;
  average_rating: string;
  rating_count: number;
}

export interface WooCategory {
  id: number;
  name: string;
  slug: string;
}

export interface WooTag {
  id: number;
  name: string;
  slug: string;
}

export interface WooImage {
  id: number;
  src: string;
  name: string;
  alt: string;
}

export interface WooAttribute {
  id: number;
  name: string;
  options: string[];
}

export interface WooMeta {
  id: number;
  key: string;
  value: string;
}

export interface WooProductUpdate {
  description?: string;
  short_description?: string;
  images?: Array<{ id: number; alt: string }>;
  meta_data?: Array<{ key: string; value: string }>;
}

export interface ContentAuditResult {
  product_id: number;
  product_name: string;
  sku: string;
  issues: ContentIssue[];
  score: number;
  permalink: string;
}

export interface ContentIssue {
  field: string;
  severity: "critical" | "warning" | "info";
  message: string;
}

export interface BrandVoiceProfile {
  tone: string[];
  vocabulary_style: string;
  sentence_structure: string;
  avg_description_length: number;
  avg_short_description_length: number;
  common_phrases: string[];
  value_propositions: string[];
  formatting_patterns: string[];
  sample_descriptions: string[];
}

export interface SeoAnalysis {
  score: number;
  word_count: number;
  keyword_density: number;
  readability_score: number;
  readability_label: string;
  issues: SeoIssue[];
  suggestions: string[];
}

export interface SeoIssue {
  type: string;
  severity: "critical" | "warning" | "info";
  message: string;
}

export interface GeneratedContent {
  description: string;
  short_description: string;
  seo_score?: number;
  word_count?: number;
}

export interface BulkPreviewItem {
  product_id: number;
  product_name: string;
  sku: string;
  current_description: string;
  proposed_description: string;
  current_short_description: string;
  proposed_short_description: string;
  apply: boolean;
}

export interface TranslatedContent {
  language: string;
  description: string;
  short_description: string;
  meta_description?: string;
}

export interface PaginationMeta {
  total: number;
  count: number;
  offset: number;
  has_more: boolean;
  next_offset?: number;
}
