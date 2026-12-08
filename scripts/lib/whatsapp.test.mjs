import assert from "node:assert/strict";
import test from "node:test";

import {
  formatWhatsAppCaption,
  formatWhatsAppCouponMessages,
  getCouponWhatsAppState,
  sendWhatsAppImage,
  sendWhatsAppText,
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

test("queues coupons once and preserves their announcement status on sync", () => {
  assert.deepEqual(getCouponWhatsAppState(undefined, "2026-01-01T00:00:00.000Z"), {
    whatsapp_status: "pending",
    whatsapp_queued_at: "2026-01-01T00:00:00.000Z",
  });
  assert.deepEqual(
    getCouponWhatsAppState(
      {
        whatsapp_status: "sent",
        whatsapp_queued_at: "2026-01-01T00:00:00.000Z",
        whatsapp_sent_at: "2026-01-01T00:01:00.000Z",
        whatsapp_attempts: 1,
      },
      "2026-01-02T00:00:00.000Z",
    ),
    {
      whatsapp_status: "sent",
      whatsapp_queued_at: "2026-01-01T00:00:00.000Z",
      whatsapp_sent_at: "2026-01-01T00:01:00.000Z",
      whatsapp_attempts: 1,
    },
  );
});

test("groups coupon announcements by store with codes, rules, and source links", () => {
  const [message] = formatWhatsAppCouponMessages(
    {
      name: "Mercado Livre",
      storeUrl: "https://www.mercadolivre.com.br/",
      url: "https://www.meliuz.com.br/desconto/cupom-desconto-mercado-livre",
    },
    [
      {
        id: "coupon-1",
        title: "R$ 30 OFF em compras acima de R$ 200",
        code: "GARIMPO30",
        rules: "Válido em produtos selecionados.",
      },
      {
        id: "coupon-2",
        title: "Frete grátis",
        code: "FRETEGRATIS",
        rules: "",
      },
    ],
  );

  assert.deepEqual(message.couponIds, ["coupon-1", "coupon-2"]);
  assert.match(message.body, /🎟️ \*CUPONS DISPONÍVEIS\*/);
  assert.match(message.body, /🏬 \*Mercado Livre\*/);
  assert.match(message.body, /Código: `GARIMPO30`/);
  assert.match(message.body, /Válido em produtos selecionados\./);
  assert.match(message.body, /Código: `FRETEGRATIS`/);
  assert.match(message.body, /https:\/\/www\.mercadolivre\.com\.br\//);
  assert.match(message.body, /https:\/\/www\.meliuz\.com\.br\/desconto/);
});

test("splits large coupon digests without losing coupon IDs", () => {
  const coupons = Array.from({ length: 40 }, (_, index) => ({
    id: `coupon-${index}`,
    title: `Discount ${index} ${"x".repeat(180)}`,
    code: `CODE${index}`,
    rules: "Selected items only. ".repeat(20),
  }));
  const messages = formatWhatsAppCouponMessages(
    {
      name: "Mercado Livre",
      storeUrl: "https://www.mercadolivre.com.br/",
      url: "https://www.meliuz.com.br/desconto/cupom-desconto-mercado-livre",
    },
    coupons,
  );

  assert.ok(messages.length > 1);
  assert.ok(messages.every((message) => message.body.length <= 3_500));
  assert.deepEqual(
    messages.flatMap((message) => message.couponIds),
    coupons.map((coupon) => coupon.id),
  );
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

test("sends coupon text to the Whapi text endpoint", async () => {
  let request;
  await sendWhatsAppText({
    apiUrl: "https://gate.whapi.cloud/messages/image",
    apiKey: "test-token",
    channelId: "12345@newsletter",
    body: "*Cupons disponíveis*",
    fetchImpl: async (url, options) => {
      request = { url: String(url), options };
      return { ok: true, status: 200 };
    },
  });

  assert.equal(request.url, "https://gate.whapi.cloud/messages/text");
  assert.equal(request.options.method, "POST");
  assert.equal(request.options.headers.Authorization, "Bearer test-token");
  assert.deepEqual(JSON.parse(request.options.body), {
    to: "12345@newsletter",
    body: "*Cupons disponíveis*",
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
