export class WhatsAppApiError extends Error {
  constructor(status) {
    super(`WhatsApp API rejected the offer (HTTP ${status}).`);
    this.name = "WhatsAppApiError";
    this.status = status;
  }
}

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
