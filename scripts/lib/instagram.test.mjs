import assert from "node:assert/strict";
import test from "node:test";

import {
  formatInstagramCaption,
  getInstagramPublishingQuota,
  InstagramApiError,
  publishInstagramImage,
} from "./instagram.mjs";

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

test("formats a product post with its site page, price, and affiliate disclosure", () => {
  const caption = formatInstagramCaption(
    {
      produto_id: "MLB1234567890",
      titulo: "Fone sem fio",
      preco: "R$ 199,90",
      preco_promocional: "R$ 149,90",
      cupom: "FONE10",
    },
    "https://garimpo-store-three.vercel.app",
  );

  assert.match(caption, /🔥 ACHADO NO GARIMPO/);
  assert.match(caption, /Fone sem fio/);
  assert.match(caption, /Por: R\$ 149,90 \(antes R\$ 199,90\)/);
  assert.match(caption, /Cupom: FONE10/);
  assert.match(
    caption,
    /https:\/\/garimpo-store-three\.vercel\.app\/produto\/MLB1234567890/,
  );
  assert.match(caption, /Link de afiliado/);
});

test("publishes a public JPEG through container, status, and publish requests", async () => {
  const requests = [];
  const responses = [
    jsonResponse({ id: "container-123" }),
    jsonResponse({ status_code: "FINISHED" }),
    jsonResponse({ id: "media-456" }),
  ];
  const result = await publishInstagramImage({
    accessToken: "test-access-token",
    apiVersion: "v27.0",
    caption: "Oferta no Garimpo",
    fetchImpl: async (url, options) => {
      requests.push({ url: new URL(url), options });
      return responses.shift();
    },
    imageUrl: "https://http2.mlstatic.com/product-F.jpg",
    instagramUserId: "123456789",
  });

  assert.deepEqual(result, {
    containerId: "container-123",
    mediaId: "media-456",
  });
  assert.equal(requests.length, 3);
  assert.equal(
    requests[0].url.href,
    "https://graph.facebook.com/v27.0/123456789/media",
  );
  assert.equal(requests[0].options.method, "POST");
  assert.equal(
    requests[0].options.headers.Authorization,
    "Bearer test-access-token",
  );
  assert.deepEqual(JSON.parse(requests[0].options.body), {
    image_url: "https://http2.mlstatic.com/product-F.jpg",
    caption: "Oferta no Garimpo",
  });
  assert.equal(requests[1].url.searchParams.get("fields"), "status_code");
  assert.equal(
    requests[2].url.href,
    "https://graph.facebook.com/v27.0/123456789/media_publish",
  );
  assert.deepEqual(JSON.parse(requests[2].options.body), {
    creation_id: "container-123",
  });
});

test("waits while Instagram processes the media container", async () => {
  let sleeps = 0;
  const responses = [
    jsonResponse({ id: "container-123" }),
    jsonResponse({ status_code: "IN_PROGRESS" }),
    jsonResponse({ status_code: "FINISHED" }),
    jsonResponse({ id: "media-456" }),
  ];
  await publishInstagramImage({
    accessToken: "test-access-token",
    apiVersion: "v27.0",
    caption: "Oferta no Garimpo",
    fetchImpl: async () => responses.shift(),
    imageUrl: "https://http2.mlstatic.com/product-F.jpg",
    instagramUserId: "123456789",
    sleep: async () => {
      sleeps += 1;
    },
  });

  assert.equal(sleeps, 1);
});

test("reads the current Instagram publishing quota", async () => {
  let requestUrl;
  const quota = await getInstagramPublishingQuota({
    accessToken: "test-access-token",
    apiVersion: "v27.0",
    fetchImpl: async (url, options) => {
      requestUrl = new URL(url);
      assert.equal(options.headers.Authorization, "Bearer test-access-token");
      return jsonResponse({
        data: [{ quota_usage: 12, config: { quota_total: 50 } }],
      });
    },
    instagramUserId: "123456789",
  });

  assert.deepEqual(quota, { usage: 12, total: 50 });
  assert.equal(
    requestUrl.pathname,
    "/v27.0/123456789/content_publishing_limit",
  );
  assert.equal(requestUrl.searchParams.get("fields"), "quota_usage,config");
});

test("preserves the Graph API error code and message", async () => {
  await assert.rejects(
    publishInstagramImage({
      accessToken: "test-access-token",
      apiVersion: "v27.0",
      caption: "Oferta no Garimpo",
      fetchImpl: async () =>
        jsonResponse(
          { error: { code: 10, message: "Permission denied." } },
          403,
        ),
      imageUrl: "https://http2.mlstatic.com/product-F.jpg",
      instagramUserId: "123456789",
    }),
    (error) =>
      error instanceof InstagramApiError &&
      error.status === 403 &&
      error.code === 10 &&
      /Permission denied/.test(error.message),
  );
});
