const MAX_CAPTION_LENGTH = 2_200;
const MAX_CONTAINER_POLLS = 30;
const CONTAINER_POLL_INTERVAL_MS = 2_000;

export class InstagramApiError extends Error {
  constructor(status, message, code) {
    super(
      `Instagram Graph API rejected the request (HTTP ${status}${code ? `, code ${code}` : ""}): ${message}`,
    );
    this.name = "InstagramApiError";
    this.status = status;
    this.code = code;
  }
}

function assertGraphApiVersion(version) {
  if (!/^v\d+\.\d+$/.test(version)) {
    throw new Error("INSTAGRAM_GRAPH_API_VERSION must look like v27.0.");
  }
}

async function graphRequest({
  accessToken,
  apiVersion,
  fetchImpl,
  method,
  params,
  path,
}) {
  const url = new URL(
    `${apiVersion}/${path.replace(/^\/+/, "")}`,
    "https://graph.facebook.com/",
  );
  const headers = { Authorization: `Bearer ${accessToken}` };
  const options = {
    method,
    headers,
    signal: AbortSignal.timeout(20_000),
  };

  if (method === "GET") {
    for (const [key, value] of Object.entries(params ?? {})) {
      url.searchParams.set(key, String(value));
    }
  } else {
    headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(params ?? {});
  }

  const response = await fetchImpl(url, options);
  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error(
      `Instagram Graph API returned invalid JSON (HTTP ${response.status}).`,
    );
  }

  if (!result || typeof result !== "object" || Array.isArray(result)) {
    throw new Error(
      `Instagram Graph API returned an unexpected response (HTTP ${response.status}).`,
    );
  }

  if (!response.ok || result.error) {
    const apiError = result.error ?? {};
    const message =
      typeof apiError.message === "string"
        ? apiError.message
        : "No error details were returned.";
    throw new InstagramApiError(
      response.status,
      message.slice(0, 500),
      apiError.code,
    );
  }

  return result;
}

export function formatInstagramCaption(offer, siteUrl) {
  const productId = offer.produto_id ?? offer.id;
  const title =
    typeof offer.titulo === "string"
      ? offer.titulo.replace(/\s+/g, " ").trim()
      : "";
  if (!productId || !title) {
    throw new Error("Instagram post requires a product ID and title.");
  }

  const baseUrl = new URL(siteUrl);
  if (baseUrl.protocol !== "https:") {
    throw new Error("INSTAGRAM_SITE_URL must use HTTPS.");
  }
  baseUrl.pathname = `${baseUrl.pathname.replace(/\/+$/, "")}/produto/${encodeURIComponent(productId)}`;
  baseUrl.search = "";
  baseUrl.hash = "";

  const promotionalPrice =
    typeof offer.preco_promocional === "string"
      ? offer.preco_promocional.trim()
      : "";
  const regularPrice =
    typeof offer.preco === "string" ? offer.preco.trim() : "";
  const price = promotionalPrice && promotionalPrice !== regularPrice
    ? `🔥 Por: ${promotionalPrice}${regularPrice ? ` (antes ${regularPrice})` : ""}`
    : regularPrice
      ? `💰 ${regularPrice}`
      : typeof offer.preco_valor === "number"
        ? `💰 ${new Intl.NumberFormat("pt-BR", {
            style: "currency",
            currency: "BRL",
          }).format(offer.preco_valor)}`
        : "💰 Confira o preço no site";

  const coupon =
    typeof offer.cupom === "string" ? offer.cupom.trim() : "";
  const lines = [
    "🔥 ACHADO NO GARIMPO",
    "",
    title.slice(0, 650),
    price,
    ...(coupon ? [`🏷️ Cupom: ${coupon.slice(0, 100)}`] : []),
    "",
    "🛍️ Veja os detalhes da oferta:",
    baseUrl.href,
    "",
    "Link de afiliado: podemos receber comissão sem custo adicional.",
    "#Garimpo #Ofertas #Achadinhos",
  ];
  const caption = lines.join("\n");
  if (caption.length > MAX_CAPTION_LENGTH) {
    throw new Error("Instagram caption exceeds the 2,200-character limit.");
  }

  return caption;
}

export async function getInstagramPublishingQuota({
  accessToken,
  apiVersion,
  fetchImpl = fetch,
  instagramUserId,
}) {
  assertGraphApiVersion(apiVersion);
  const result = await graphRequest({
    accessToken,
    apiVersion,
    fetchImpl,
    method: "GET",
    params: { fields: "quota_usage,config" },
    path: `${encodeURIComponent(instagramUserId)}/content_publishing_limit`,
  });
  const quota = result.data?.[0];
  const usage = Number(quota?.quota_usage);
  const total = Number(quota?.config?.quota_total);
  if (
    !Number.isSafeInteger(usage) ||
    usage < 0 ||
    !Number.isSafeInteger(total) ||
    total <= 0
  ) {
    throw new Error("Instagram returned invalid content-publishing quota data.");
  }

  return { usage, total };
}

export async function publishInstagramImage({
  accessToken,
  apiVersion,
  caption,
  fetchImpl = fetch,
  imageUrl,
  instagramUserId,
  sleep = (milliseconds) =>
    new Promise((resolve) => setTimeout(resolve, milliseconds)),
}) {
  assertGraphApiVersion(apiVersion);
  if (!/^\d+$/.test(instagramUserId ?? "")) {
    throw new Error("INSTAGRAM_USER_ID must be a numeric Instagram account ID.");
  }
  if (!accessToken) {
    throw new Error("INSTAGRAM_ACCESS_TOKEN is required.");
  }
  const image = new URL(imageUrl);
  if (image.protocol !== "https:" || !/\.jpe?g$/i.test(image.pathname)) {
    throw new Error("Instagram posts require a public HTTPS JPEG image URL.");
  }
  if (!caption.trim() || caption.length > MAX_CAPTION_LENGTH) {
    throw new Error("Instagram caption must contain 1 to 2,200 characters.");
  }

  const container = await graphRequest({
    accessToken,
    apiVersion,
    fetchImpl,
    method: "POST",
    params: { image_url: image.href, caption },
    path: `${encodeURIComponent(instagramUserId)}/media`,
  });
  if (typeof container.id !== "string" || !container.id) {
    throw new Error("Instagram did not return a media container ID.");
  }

  let ready = false;
  for (let attempt = 0; attempt < MAX_CONTAINER_POLLS; attempt += 1) {
    const status = await graphRequest({
      accessToken,
      apiVersion,
      fetchImpl,
      method: "GET",
      params: { fields: "status_code" },
      path: encodeURIComponent(container.id),
    });

    if (status.status_code === "FINISHED") {
      ready = true;
      break;
    }
    if (status.status_code === "ERROR" || status.status_code === "EXPIRED") {
      throw new Error(
        `Instagram media container cannot be published (${status.status_code}).`,
      );
    }
    if (status.status_code !== "IN_PROGRESS") {
      throw new Error("Instagram returned an unknown media container status.");
    }
    if (attempt < MAX_CONTAINER_POLLS - 1) {
      await sleep(CONTAINER_POLL_INTERVAL_MS);
    }
  }
  if (!ready) {
    throw new Error("Instagram media container did not finish processing in time.");
  }

  const published = await graphRequest({
    accessToken,
    apiVersion,
    fetchImpl,
    method: "POST",
    params: { creation_id: container.id },
    path: `${encodeURIComponent(instagramUserId)}/media_publish`,
  });
  if (typeof published.id !== "string" || !published.id) {
    throw new Error("Instagram did not return a published media ID.");
  }

  return { containerId: container.id, mediaId: published.id };
}
