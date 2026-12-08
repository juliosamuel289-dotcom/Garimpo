export class WhatsAppApiError extends Error {
  constructor(status) {
    super(`WhatsApp API rejected the message (HTTP ${status}).`);
    this.name = "WhatsAppApiError";
    this.status = status;
  }
}

const MAX_COUPON_MESSAGE_LENGTH = 3_500;

export function formatWhatsAppCaption(offer) {
  const lines = [`🎁 *${offer.titulo}*`, ""];
  const promotionalPrice =
    typeof offer.preco_promocional === "string"
      ? offer.preco_promocional
      : null;

  if (promotionalPrice && promotionalPrice !== offer.preco) {
    if (offer.preco) {
      lines.push(`💸 De: ${offer.preco}`);
    }
    lines.push(`🔥 POR: ${promotionalPrice}`);
  } else if (offer.preco) {
    lines.push(`🔥 POR: ${offer.preco}`);
  } else {
    lines.push("🔥 Confira o preço no link");
  }

  const coupon = typeof offer.cupom === "string" ? offer.cupom.trim() : "";
  if (coupon) {
    lines.push(`🏷️ Cupom: ${coupon}`);
  }

  lines.push(
    "",
    "🛒 Compre aqui:",
    `🔗 ${offer.link}`,
    "",
    "⚠️ Anúncio | Preço e estoque podem variar.",
  );
  return lines.join("\n");
}

function cleanCouponText(value, maxLength) {
  return typeof value === "string"
    ? value.replace(/\s+/g, " ").trim().slice(0, maxLength)
    : "";
}

export function getCouponWhatsAppState(existing, queuedAt) {
  const status = existing?.whatsapp_status;
  const state = {
    whatsapp_status:
      typeof status === "string" && status ? status : "pending",
    whatsapp_queued_at: existing?.whatsapp_queued_at ?? queuedAt,
  };

  for (const field of [
    "whatsapp_attempts",
    "whatsapp_last_attempt_at",
    "whatsapp_sent_at",
    "whatsapp_last_error",
  ]) {
    if (existing?.[field] !== undefined) {
      state[field] = existing[field];
    }
  }
  return state;
}

function formatCouponBatch(store, coupons, part, totalParts) {
  const lines = [
    "🎟️ *CUPONS DISPONÍVEIS*",
    `🏬 *${store.name}*`,
    ...(totalParts > 1 ? [`📄 Parte ${part} de ${totalParts}`] : []),
    "",
  ];

  for (const [index, coupon] of coupons.entries()) {
    lines.push(
      `${index + 1}. *${cleanCouponText(coupon.title, 220)}*`,
      `   🔑 Código: \`${cleanCouponText(coupon.code, 64)}\``,
    );
    const rules = cleanCouponText(coupon.rules, 420);
    if (rules) {
      lines.push(`   📌 ${rules}`);
    }
    lines.push("");
  }

  lines.push(
    `🛍️ Acesse a loja: ${store.storeUrl}`,
    `🔎 Consulte regras e cupons na Méliuz: ${store.url}`,
    "",
    "⚠️ Cupons sujeitos a regras, disponibilidade e validade. Confira antes de comprar.",
  );
  return lines.join("\n");
}

export function formatWhatsAppCouponMessages(store, coupons) {
  const chunks = [];
  let currentChunk = [];

  for (const coupon of coupons) {
    const candidate = [...currentChunk, coupon];
    if (
      currentChunk.length > 0 &&
      formatCouponBatch(store, candidate, 1, 1).length >
        MAX_COUPON_MESSAGE_LENGTH - 32
    ) {
      chunks.push(currentChunk);
      currentChunk = [coupon];
    } else {
      currentChunk = candidate;
    }
  }
  if (currentChunk.length > 0) {
    chunks.push(currentChunk);
  }

  return chunks.map((chunk, index) => ({
    body: formatCouponBatch(store, chunk, index + 1, chunks.length),
    couponIds: chunk.map((coupon) => coupon.id),
  }));
}

export async function sendWhatsAppImage({
  apiUrl,
  apiKey,
  channelId,
  mediaUrl,
  caption,
  fetchImpl = fetch,
}) {
  const endpoint = new URL(apiUrl);
  if (endpoint.protocol !== "https:") {
    throw new Error("WHATSAPP_API_URL must use HTTPS.");
  }
  if (!channelId.endsWith("@newsletter")) {
    throw new Error("WHATSAPP_CHANNEL_ID must end with @newsletter.");
  }
  if (new URL(mediaUrl).protocol !== "https:") {
    throw new Error("The WhatsApp offer image URL must use HTTPS.");
  }

  let response;
  try {
    response = await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        to: channelId,
        media: mediaUrl,
        caption,
      }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new Error("Could not reach the WhatsApp API.");
  }

  if (!response.ok) {
    throw new WhatsAppApiError(response.status);
  }
}

export async function sendWhatsAppText({
  apiUrl,
  apiKey,
  channelId,
  body,
  fetchImpl = fetch,
}) {
  const endpoint = new URL(apiUrl);
  if (endpoint.protocol !== "https:") {
    throw new Error("WHATSAPP_API_URL must use HTTPS.");
  }
  if (!channelId.endsWith("@newsletter")) {
    throw new Error("WHATSAPP_CHANNEL_ID must end with @newsletter.");
  }
  if (!body.trim()) {
    throw new Error("WhatsApp text message cannot be empty.");
  }

  const imagePath = endpoint.pathname.replace(/\/+$/, "");
  if (!imagePath.endsWith("/messages/image")) {
    throw new Error(
      "WHATSAPP_API_URL must point to the Whapi.Cloud image message endpoint.",
    );
  }
  endpoint.pathname = `${imagePath.slice(0, -"/messages/image".length)}/messages/text`;

  let response;
  try {
    response = await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        to: channelId,
        body,
      }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new Error("Could not reach the WhatsApp API.");
  }

  if (!response.ok) {
    throw new WhatsAppApiError(response.status);
  }
}
