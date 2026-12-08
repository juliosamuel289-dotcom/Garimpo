import assert from "node:assert/strict";
import test from "node:test";

import {
  formatWhatsAppCaption,
  sendWhatsAppImage,
  WhatsAppApiError,
} from "./whatsapp.mjs";

test("formats the offer with the style, coupon, and notice", () => {
  const caption = formatWhatsAppCaption({
    titulo: "Fone sem fio",
    preco: "R$ 199,90",
    preco_promocional: "R$ 149,90",
    cupom: "FONE10",
    link: "https://example.com/produto",
  });

  assert.match(caption, /🎁 \*Fone sem fio\*/);
  assert.match(caption, /💸 De: R\$ 199,90/);
  assert.match(caption, /🔥 POR: R\$ 149,90/);
  assert.match(caption, /🏷️ Cupom: FONE10/);
  assert.match(caption, /🛒 Compre aqui:/);
  assert.match(caption, /https:\/\/example\.com\/produto/);
  assert.match(caption, /⚠️ Anúncio \| Preço e estoque podem variar\./);
});

test("formats the available price when there is no promotional price", () => {
  const caption = formatWhatsAppCaption({
    titulo: "Fone sem fio",
    preco: "R$ 199,90",
    link: "https://example.com/produto",
  });

  assert.match(caption, /🔥 POR: R\$ 199,90/);
  assert.doesNotMatch(caption, /💸 De:|🏷️ Cupom:/);
  assert.doesNotMatch(caption, /Cupom:/);
});

test("sends an authenticated image message to the configured channel", async () => {
  let request;
  await sendWhatsAppImage({
    apiUrl: "https://gate.whapi.cloud/messages/image",
    apiKey: "test-token",
    channelId: "12345@newsletter",
    mediaUrl: "https://images.example.com/product.jpg",
    caption: "*Oferta*",
    fetchImpl: async (url, options) => {
      request = { url: String(url), options };
      return { ok: true, status: 200 };
    },
  });

  assert.equal(request.url, "https://gate.whapi.cloud/messages/image");
  assert.equal(request.options.method, "POST");
  assert.equal(request.options.headers.Authorization, "Bearer test-token");
  assert.deepEqual(JSON.parse(request.options.body), {
    to: "12345@newsletter",
    media: "https://images.example.com/product.jpg",
    caption: "*Oferta*",
  });
});

test("surfaces API rate limits as a typed error", async () => {
  await assert.rejects(
    sendWhatsAppImage({
      apiUrl: "https://gate.whapi.cloud/messages/image",
      apiKey: "test-token",
      channelId: "@newsletter",
      mediaUrl: "https://images.example.com/product.jpg",
      caption: "Oferta",
      fetchImpl: async () => ({ ok: false, status: 429 }),
    }),
    (error) => error instanceof WhatsAppApiError && error.status === 429,
  );
});
