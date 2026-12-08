import * as cheerio from "cheerio";
import { getHighResolutionMercadoLivreImageUrl } from "./mercadolivre-image.mjs";

const MAX_HTML_SIZE = 5 * 1024 * 1024;
const MAX_LIST_PAGES = 20;
const PAGE_FETCH_CONCURRENCY = 3;
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36";

function assertAllowedHost(value, allowedDomain) {
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    (url.hostname !== allowedDomain &&
      !url.hostname.endsWith(`.${allowedDomain}`))
  ) {
    throw new Error(`Unexpected external host: ${url.hostname}`);
  }
  return url;
}

function getAffiliateLink(value, affiliateTool) {
  const url = assertAllowedHost(
    value.replace(/\?\?/, "?"),
    "mercadolivre.com.br",
  );
  if (!/^\/(?:MLB-?\d+|[^/]+\/(?:p|up)\/MLB[^/]+)/i.test(url.pathname)) {
    throw new Error(
      "Profile product link does not look like a Mercado Livre item.",
    );
  }
  url.searchParams.set("matt_tool", affiliateTool);
  return url.href;
}

function getProductId(value) {
  const url = new URL(value.replace(/\?\?/, "?"));
  const hashParams = new URLSearchParams(url.hash.slice(1));
  const productIds = [
    url.searchParams.get("wid"),
    url.searchParams.get("pdp_filters")?.match(/item_id:(MLB-?\d+)/i)?.[1],
    hashParams.get("wid"),
    url.pathname.match(/MLB-?\d+/i)?.[0],
  ];

  for (const productId of productIds) {
    if (productId && /^MLB-?\d+$/i.test(productId)) {
      return productId.toUpperCase();
    }
  }

  throw new Error("Could not identify the product in its Mercado Livre URL.");
}

function parsePrice(value) {
  const match = value?.match(
    /(?:Agora:\s*)?([\d.]+)\s*reais?(?:\s+com\s+(\d+)\s+centavos?)?/i,
  );
  if (!match) {
    return { label: null, amount: null };
  }

  const whole = Number(match[1].replace(/\./g, ""));
  const cents = Number((match[2] ?? "0").padStart(2, "0"));
  if (!Number.isSafeInteger(whole) || !Number.isInteger(cents) || cents > 99) {
    throw new Error("Could not parse a product price from the public profile.");
  }

  return {
    label: `R$ ${whole.toLocaleString("pt-BR")},${String(cents).padStart(2, "0")}`,
    amount: whole + cents / 100,
  };
}

function extractRenderingContext(html) {
  const scriptText = cheerio
    .load(html)("#__NORDIC_RENDERING_CTX__")
    .text();
  const assignmentIndex = scriptText.indexOf("_n.ctx.r=");
  const jsonStart = scriptText.indexOf("{", assignmentIndex);
  if (assignmentIndex < 0 || jsonStart < 0) {
    throw new Error("Mercado Livre list pagination data was not found.");
  }

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = jsonStart; index < scriptText.length; index += 1) {
    const character = scriptText[index];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (character === "\\") {
        escaped = true;
      } else if (character === '"') {
        inString = false;
      }
      continue;
    }

    if (character === '"') {
      inString = true;
    } else if (character === "{") {
      depth += 1;
    } else if (character === "}") {
      depth -= 1;
      if (depth === 0) {
        return JSON.parse(scriptText.slice(jsonStart, index + 1));
      }
    }
  }

  throw new Error("Mercado Livre list pagination data was incomplete.");
}

export function parseListPagination(html) {
  const pageProps = extractRenderingContext(html).appProps?.pageProps;
  const totalItems = Number(pageProps?.totalItems);
  const limit = Number(pageProps?.limit);
  const page = Number(pageProps?.page);

  if (
    !Number.isSafeInteger(totalItems) ||
    totalItems < 0 ||
    !Number.isSafeInteger(limit) ||
    limit <= 0 ||
    !Number.isSafeInteger(page) ||
    page < 1
  ) {
    throw new Error("Mercado Livre returned invalid list pagination data.");
  }

  return { totalItems, limit, page };
}

export function parseProfileListUrls(html, profileUrl) {
  const profile = new URL(profileUrl);
  const profilePath = profile.pathname.replace(/\/+$/, "");
  const listPathPrefix = `${profilePath}/`;
  const $ = cheerio.load(html);
  const urls = new Set();

  $("a[href]").each((_, anchor) => {
    const href = $(anchor).attr("href");
    if (!href) {
      return;
    }

    const url = new URL(href, profile);
    const path = url.pathname.replace(/\/+$/, "");
    const listId = path.startsWith(listPathPrefix)
      ? path.slice(listPathPrefix.length)
      : "";
    if (url.origin !== profile.origin || !listId || listId.includes("/")) {
      return;
    }

    url.search = "";
    url.hash = "";
    urls.add(url.href);
  });

  return [...urls];
}

export function parseProducts(html, affiliateTool) {
  if (!/^\d+$/.test(affiliateTool ?? "")) {
    throw new Error("MELI_AFFILIATE_TOOL must contain the affiliate tracking code.");
  }

  const $ = cheerio.load(html);
  const cards = $("main .poly-card");
  const products = [];

  cards.each((_, card) => {
    const element = $(card);
    const titleElement = element.find("a.poly-component__title").first();
    const title = titleElement.text().trim();
    const rawLink = titleElement.attr("href");
    const sourceImageUrl = element
      .find("img.poly-component__picture")
      .first()
      .attr("src");
    if (!title || !rawLink || !sourceImageUrl) {
      throw new Error("A product is missing its title, link, or image.");
    }

    const imageUrl = getHighResolutionMercadoLivreImageUrl(sourceImageUrl);
    assertAllowedHost(imageUrl, "mlstatic.com");
    const affiliateLink = getAffiliateLink(rawLink, affiliateTool);
    const price = parsePrice(
      element.find(".poly-price__current [aria-label]").first().attr("aria-label"),
    );

    products.push({
      id: getProductId(rawLink),
      titulo: title,
      link: affiliateLink,
      imagem: imageUrl,
      preco: price.label,
      preco_valor: price.amount,
      categoria: "Recomendados",
    });
  });

  return products;
}

export async function fetchProfileProducts({
  profileUrl,
  affiliateTool,
  fetchImpl = fetch,
}) {
  const headers = {
    "Accept-Language": "pt-BR,pt;q=0.9",
    "User-Agent": USER_AGENT,
  };

  async function fetchHtml(url) {
    const response = await fetchImpl(url, {
      headers,
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) {
      throw new Error(`Mercado Livre profile returned HTTP ${response.status}.`);
    }

    const html = await response.text();
    if (Buffer.byteLength(html) > MAX_HTML_SIZE) {
      throw new Error("Mercado Livre profile response exceeded the size limit.");
    }
    return html;
  }

  const profileHtml = await fetchHtml(profileUrl);
  const listUrls = parseProfileListUrls(profileHtml, profileUrl);
  if (listUrls.length === 0) {
    throw new Error("No public product lists were found on the Mercado Livre profile.");
  }

  const productsById = new Map();
  const addProducts = (html) => {
    for (const product of parseProducts(html, affiliateTool)) {
      if (!productsById.has(product.id)) {
        productsById.set(product.id, product);
      }
    }
  };

  for (const listUrl of listUrls) {
    const firstPageUrl = new URL(listUrl);
    firstPageUrl.searchParams.delete("page");
    const firstPageHtml = await fetchHtml(firstPageUrl);
    const pagination = parseListPagination(firstPageHtml);
    if (pagination.page !== 1) {
      throw new Error("Mercado Livre did not return the first list page.");
    }

    const totalPages = Math.ceil(pagination.totalItems / pagination.limit);
    if (totalPages > MAX_LIST_PAGES) {
      throw new Error(
        `Mercado Livre list exceeds the ${MAX_LIST_PAGES}-page synchronization limit.`,
      );
    }
    addProducts(firstPageHtml);

    for (
      let firstPage = 2;
      firstPage <= totalPages;
      firstPage += PAGE_FETCH_CONCURRENCY
    ) {
      const pages = Array.from(
        {
          length: Math.min(
            PAGE_FETCH_CONCURRENCY,
            totalPages - firstPage + 1,
          ),
        },
        (_, index) => firstPage + index,
      );
      const pageHtml = await Promise.all(
        pages.map(async (page) => {
          const url = new URL(listUrl);
          url.searchParams.set("page", String(page));
          const html = await fetchHtml(url);
          const pagePagination = parseListPagination(html);
          if (
            pagePagination.page !== page ||
            pagePagination.totalItems !== pagination.totalItems ||
            pagePagination.limit !== pagination.limit
          ) {
            throw new Error(
              `Mercado Livre returned inconsistent pagination for list page ${page}.`,
            );
          }
          return html;
        }),
      );
      for (const html of pageHtml) {
        addProducts(html);
      }
    }
  }

  if (productsById.size === 0) {
    throw new Error("No products found on the public profile; nothing was synced.");
  }

  return [...productsById.values()];
}
