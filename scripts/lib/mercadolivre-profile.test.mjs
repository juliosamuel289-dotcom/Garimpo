import assert from "node:assert/strict";
import test from "node:test";

import { fetchProfileProducts } from "./mercadolivre-profile.mjs";
import { getHighResolutionMercadoLivreImageUrl } from "./mercadolivre-image.mjs";

const PROFILE_URL = "https://www.mercadolivre.com.br/social/test-user/lists";
const AFFILIATE_TOOL = "51963698";

function productCard(id, title = `Produto ${id}`) {
  return `
    <div class="poly-card">
      <a class="poly-component__title" href="https://www.mercadolivre.com.br/${id}?wid=${id}">${title}</a>
      <img class="poly-component__picture" src="https://http2.mlstatic.com/${id}-AB.webp">
    </div>
  `;
}

function listPage(page, totalItems, limit, productIds) {
  const context = {
    appProps: {
      pageProps: {
        totalItems,
        limit,
        page: String(page),
      },
    },
  };

  return `
    <script id="__NORDIC_RENDERING_CTX__">_n.ctx.r=${JSON.stringify(context)};</script>
    <main>${productIds.map((id) => productCard(id)).join("")}</main>
  `;
}

function response(html, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => html,
  };
}

test("collects every page from discovered lists and de-duplicates product IDs", async () => {
  const calls = [];
  const pages = new Map([
    [
      `${PROFILE_URL}/list-one`,
      listPage(1, 4, 2, ["MLB1234567890", "MLB1234567891"]),
    ],
    [
      `${PROFILE_URL}/list-one?page=2`,
      listPage(2, 4, 2, ["MLB1234567892", "MLB1234567891"]),
    ],
    [
      `${PROFILE_URL}/list-two`,
      listPage(1, 2, 16, ["MLB1234567890", "MLB1234567893"]),
    ],
  ]);
  const products = await fetchProfileProducts({
    profileUrl: PROFILE_URL,
    affiliateTool: AFFILIATE_TOOL,
    fetchImpl: async (url) => {
      const requestUrl = String(url);
      calls.push(requestUrl);
      if (requestUrl === PROFILE_URL) {
        return response(`
          <a href="${PROFILE_URL}/list-one#tracking_id=one">Lista 1</a>
          <a href="${PROFILE_URL}/list-two?source=profile">Lista 2</a>
          <a href="https://example.com${PROFILE_URL}/untrusted">Ignorar</a>
        `);
      }
      const html = pages.get(requestUrl);
      assert.ok(html, `Unexpected request: ${requestUrl}`);
      return response(html);
    },
  });

  assert.deepEqual(
    products.map((product) => product.id),
    ["MLB1234567890", "MLB1234567891", "MLB1234567892", "MLB1234567893"],
  );
  assert.equal(calls.length, 4);
  assert.ok(products.every((product) => product.link.includes("matt_tool=51963698")));
  assert.equal(
    products[0].imagem,
    "https://http2.mlstatic.com/MLB1234567890-F.webp",
  );
});

test("upgrades thumbnail filenames and preserves unrelated image URLs", () => {
  assert.equal(
    getHighResolutionMercadoLivreImageUrl(
      "https://http2.mlstatic.com/D_Q_NP_2X_612890-MLB108935264821_032026-AB-kit-2-bone-basico.webp",
    ),
    "https://http2.mlstatic.com/D_Q_NP_2X_612890-MLB108935264821_032026-F.webp",
  );
  assert.equal(
    getHighResolutionMercadoLivreImageUrl(
      "https://http2.mlstatic.com/D_Q_NP_2X_612890-MLB108935264821_032026-F.webp",
    ),
    "https://http2.mlstatic.com/D_Q_NP_2X_612890-MLB108935264821_032026-F.webp",
  );
  assert.equal(
    getHighResolutionMercadoLivreImageUrl(
      "https://http2.mlstatic.com/D_Q_NP_2X_612890-MLB108935264821_032026-F.webp",
      "jpeg",
    ),
    "https://http2.mlstatic.com/D_Q_NP_2X_612890-MLB108935264821_032026-F.jpg",
  );
  assert.equal(
    getHighResolutionMercadoLivreImageUrl(
      "https://images.example.com/product-AB.webp",
    ),
    "https://images.example.com/product-AB.webp",
  );
});

test("continues through empty pages until the last declared page", async () => {
  const profileListUrl = `${PROFILE_URL}/list-one`;
  const requests = [];
  const products = await fetchProfileProducts({
    profileUrl: PROFILE_URL,
    affiliateTool: AFFILIATE_TOOL,
    fetchImpl: async (url) => {
      const requestUrl = String(url);
      requests.push(requestUrl);
      if (requestUrl === PROFILE_URL) {
        return response(`<a href="${profileListUrl}">Lista</a>`);
      }
      const page = Number(new URL(requestUrl).searchParams.get("page") ?? 1);
      const ids = page === 1
        ? ["MLB2234567890"]
        : page === 4
          ? ["MLB2234567891"]
          : [];
      return response(listPage(page, 4, 1, ids));
    },
  });

  assert.deepEqual(
    products.map((product) => product.id),
    ["MLB2234567890", "MLB2234567891"],
  );
  assert.equal(requests.length, 5);
});

test("fails the sync instead of returning partial products when a list page fails", async () => {
  const profileListUrl = `${PROFILE_URL}/list-one`;
  await assert.rejects(
    fetchProfileProducts({
      profileUrl: PROFILE_URL,
      affiliateTool: AFFILIATE_TOOL,
      fetchImpl: async (url) => {
        const requestUrl = String(url);
        if (requestUrl === PROFILE_URL) {
          return response(`<a href="${profileListUrl}">Lista</a>`);
        }
        if (new URL(requestUrl).searchParams.get("page") === "2") {
          return response("", 503);
        }
        return response(listPage(1, 2, 1, ["MLB3234567890"]));
      },
    }),
    /HTTP 503/,
  );
});
