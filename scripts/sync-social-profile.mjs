import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { appendFile } from "node:fs/promises";
import * as cheerio from "cheerio";
import nextEnv from "@next/env";

const { loadEnvConfig } = nextEnv;
loadEnvConfig(process.cwd());

const PROFILE_URL =
  "https://www.mercadolivre.com.br/social/juliosamuel000/lists";
const AFFILIATE_TOOL = process.env.MELI_AFFILIATE_TOOL;
const MAX_HTML_SIZE = 5 * 1024 * 1024;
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

function getAffiliateLink(value) {
  const url = assertAllowedHost(value.replace(/\?\?/, "?"), "mercadolivre.com.br");
  if (!/^\/(?:MLB-?\d+|[^/]+\/(?:p|up)\/MLB[^/]+)/i.test(url.pathname)) {
    throw new Error("Profile product link does not look like a Mercado Livre item.");
  }
  url.searchParams.set("matt_tool", AFFILIATE_TOOL);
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

function parseProducts(html) {
  const $ = cheerio.load(html);
  const cards = $("main .poly-card");
  if (cards.length === 0) {
    throw new Error("No products found on the public profile; nothing was synced.");
  }

  const products = [];
  cards.each((_, card) => {
    const element = $(card);
    const titleElement = element.find("a.poly-component__title").first();
    const title = titleElement.text().trim();
    const rawLink = titleElement.attr("href");
    const imageUrl = element.find("img.poly-component__picture").first().attr("src");
    if (!title || !rawLink || !imageUrl) {
      throw new Error("A product is missing its title, link, or image.");
    }

    assertAllowedHost(imageUrl, "mlstatic.com");
    const affiliateLink = getAffiliateLink(rawLink);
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

async function fetchProducts() {
  const response = await fetch(PROFILE_URL, {
    headers: {
      "Accept-Language": "pt-BR,pt;q=0.9",
      "User-Agent": USER_AGENT,
    },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    throw new Error(`Mercado Livre profile returned HTTP ${response.status}.`);
  }

  const html = await response.text();
  if (Buffer.byteLength(html) > MAX_HTML_SIZE) {
    throw new Error("Mercado Livre profile response exceeded the size limit.");
  }
  return parseProducts(html);
}

async function main() {
  if (!AFFILIATE_TOOL || !/^\d+$/.test(AFFILIATE_TOOL)) {
    throw new Error("MELI_AFFILIATE_TOOL must contain the affiliate tracking code.");
  }

  const products = await fetchProducts();
  if (new Set(products.map((product) => product.id)).size !== products.length) {
    throw new Error("The public profile contains duplicate product IDs.");
  }

  if (process.argv.includes("--dry-run")) {
    console.log(`Found ${products.length} public profile products.`);
    for (const product of products) {
      console.log(
        `${product.id}: ${product.titulo} — ${product.preco ?? "sem preço"}`,
      );
    }
    return;
  }

  const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!serviceAccountJson) {
    throw new Error(
      "FIREBASE_SERVICE_ACCOUNT_JSON must contain the Firebase service account JSON.",
    );
  }

  let serviceAccount;
  try {
    serviceAccount = JSON.parse(serviceAccountJson);
  } catch {
    throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON is not valid JSON.");
  }

  if (getApps().length === 0) {
    initializeApp({ credential: cert(serviceAccount) });
  }

  const firestore = getFirestore();
  const productsCollection = firestore.collection("produtos");
  const existingSnapshot = await productsCollection.get();
  const existingProducts = new Map(
    existingSnapshot.docs.map((document) => [document.id, document.data()]),
  );
  const newProducts = products.filter(
    (product) => !existingProducts.has(product.id),
  );
  const batch = firestore.batch();
  const syncedAt = new Date().toISOString();

  for (const product of products) {
    const document = productsCollection.doc(product.id);
    batch.set(document, {
      ...product,
      busca: [product.titulo, product.categoria ?? ""]
        .join(" ")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase(),
      criado_em: existingProducts.get(product.id)?.criado_em ?? syncedAt,
    });
  }

  await batch.commit();
  console.log(`Synced ${products.length} public profile products to Firebase.`);

  if (newProducts.length === 0) {
    console.log("No new products to publish.");
  } else {
    console.log(`Found ${newProducts.length} new products to publish:`);
    for (const product of newProducts) {
      console.log(`${product.id}: ${product.titulo} — ${product.preco ?? "sem preço"}`);
    }
  }

  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (summaryPath) {
    const summary = newProducts.length === 0
      ? "## Ofertas novas\n\nNenhum produto novo nesta sincronização.\n"
      : [
          "## Ofertas novas para publicar no WhatsApp",
          "",
          "Copie cada mensagem e publique manualmente no grupo.",
          "",
          ...newProducts.flatMap((product, index) => {
            const title = product.titulo.replace(/\s+/g, " ").replace(/```/g, "'''");
            const message = [
              "🔥 OFERTA NOVA",
              "",
              title,
              product.preco ?? "Confira o preço no link",
              product.link,
            ].join("\n");
            return [
              `### Oferta ${index + 1}`,
              "",
              "```text",
              message,
              "```",
              "",
            ];
          }),
        ].join("\n");
    await appendFile(summaryPath, `${summary}\n`, "utf8");
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
