import axios, { AxiosInstance, AxiosError } from "axios";
import https from "https";
import { WooProduct, WooProductUpdate, WooCategory } from "../types.js";
import { WC_API_VERSION, MAX_PER_PAGE } from "../constants.js";

export class WooCommerceClient {
  private client: AxiosInstance;
  private baseUrl: string;

  constructor() {
    const storeUrl = process.env.WC_STORE_URL;
    const consumerKey = process.env.WC_CONSUMER_KEY;
    const consumerSecret = process.env.WC_CONSUMER_SECRET;

    if (!storeUrl || !consumerKey || !consumerSecret) {
      throw new Error(
        "Missing required environment variables: WC_STORE_URL, WC_CONSUMER_KEY, WC_CONSUMER_SECRET"
      );
    }

    this.baseUrl = `${storeUrl.replace(/\/$/, "")}/wp-json/${WC_API_VERSION}`;

    // Disable SSL verification for local dev environments (.local TLD or explicit env flag).
    // Local by Flywheel uses self-signed certificates that Node.js rejects by default.
    const isLocalDev =
      process.env.WC_DISABLE_SSL_VERIFY === "true" ||
      /\.(local|localhost|test|dev)$/.test(new URL(storeUrl).hostname);

    this.client = axios.create({
      baseURL: this.baseUrl,
      auth: {
        username: consumerKey,
        password: consumerSecret,
      },
      timeout: 30000,
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      ...(isLocalDev
        ? { httpsAgent: new https.Agent({ rejectUnauthorized: false }) }
        : {}),
    });

    if (isLocalDev) {
      console.error(
        `[ProductScribe] Local dev mode: SSL verification disabled for ${storeUrl}`
      );
    }
  }

  async getProducts(params: {
    per_page?: number;
    page?: number;
    category?: number;
    status?: string;
    orderby?: string;
    order?: string;
    search?: string;
  }): Promise<{ products: WooProduct[]; total: number }> {
    const response = await this.client.get<WooProduct[]>("/products", {
      params: {
        per_page: params.per_page ?? 20,
        page: params.page ?? 1,
        status: params.status ?? "publish",
        ...params,
      },
    });

    const total = parseInt(response.headers["x-wp-total"] ?? "0", 10);
    return { products: response.data, total };
  }

  async getProduct(id: number): Promise<WooProduct> {
    const response = await this.client.get<WooProduct>(`/products/${id}`);
    return response.data;
  }

  async updateProduct(id: number, data: WooProductUpdate): Promise<WooProduct> {
    const response = await this.client.put<WooProduct>(`/products/${id}`, data);
    return response.data;
  }

  async getTopSellingProducts(limit: number): Promise<WooProduct[]> {
    const { products } = await this.getProducts({
      per_page: Math.min(limit, MAX_PER_PAGE),
      orderby: "popularity",
      order: "desc",
    });
    return products;
  }

  async getTopRatedProducts(limit: number): Promise<WooProduct[]> {
    const { products } = await this.getProducts({
      per_page: Math.min(limit, MAX_PER_PAGE),
      orderby: "rating",
      order: "desc",
    });
    return products;
  }

  async getProductsByCategory(
    categoryId: number,
    page = 1,
    perPage = 20
  ): Promise<{ products: WooProduct[]; total: number }> {
    return this.getProducts({
      category: categoryId,
      per_page: perPage,
      page,
    });
  }

  async getCategories(): Promise<WooCategory[]> {
    const response = await this.client.get<WooCategory[]>(
      "/products/categories",
      { params: { per_page: 100 } }
    );
    return response.data;
  }

  async bulkUpdateProducts(
    updates: Array<{ id: number; data: WooProductUpdate }>
  ): Promise<WooProduct[]> {
    const results: WooProduct[] = [];
    for (const { id, data } of updates) {
      const updated = await this.updateProduct(id, data);
      results.push(updated);
    }
    return results;
  }
}

export function handleWooError(error: unknown): string {
  if (error instanceof AxiosError) {
    if (error.response) {
      switch (error.response.status) {
        case 401:
          return "Error: Authentication failed. Check your WC_CONSUMER_KEY and WC_CONSUMER_SECRET.";
        case 403:
          return "Error: Permission denied. Ensure your API key has read/write permissions.";
        case 404:
          return "Error: Resource not found. Check the product or category ID.";
        case 429:
          return "Error: Rate limit exceeded. Please wait before making more requests.";
        case 500:
          return `Error: WooCommerce server error — ${(error.response.data as { message?: string })?.message ?? "Internal server error"}.`;
        default:
          return `Error: API request failed (HTTP ${error.response.status}) — ${(error.response.data as { message?: string })?.message ?? error.message}.`;
      }
    } else if (error.code === "ECONNABORTED") {
      return "Error: Request timed out. Check your WC_STORE_URL and server connectivity.";
    } else if (error.code === "ECONNREFUSED") {
      return "Error: Connection refused. Verify WC_STORE_URL is correct and the store is online.";
    }
  }
  return `Error: ${error instanceof Error ? error.message : String(error)}`;
}
