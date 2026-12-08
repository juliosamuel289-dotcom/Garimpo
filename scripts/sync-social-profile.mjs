import { cert, getApps, initializeApp } from "firebase-admin/app";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import { appendFile } from "node:fs/promises";
import nextEnv from "@next/env";
import { fetchProfileProducts } from "./lib/mercadolivre-profile.mjs";

const { loadEnvConfig } = nextEnv;
loadEnvConfig(process.cwd());

const PROFILE_URL =
  "https://www.mercadolivre.com.br/social/juliosamuel000/lists";
const AFFILIATE_TOOL = process.env.MELI_AFFILIATE_TOOL;

function formatTelegramMessage(product) {
  return [
    "🔥 OFERTA NOVA",
    "",
    product.titulo,
    product.preco ? `💰 ${product.preco}` : "Confira o preço no link",
    "",
    product.link,
  ].join("\n");
}

async function sendTelegramMessage(token, chatId, text) {
  let response;
  try {
    response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new Error("Could not reach the Telegram Bot API.");
  }

  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error(`Telegram returned an invalid response (HTTP ${response.status}).`);
  }

  if (!response.ok || result.ok !== true) {
    throw new Error(`Telegram rejected the message (HTTP ${response.status}).`);
  }

  return typeof result.result?.message_id === "number"
    ? result.result.message_id
    : null;
}

async function sendPendingTelegramOffers(firestore) {
  const pendingSnapshot = await firestore
    .collection("telegram_offer_outbox")
    .where("status", "==", "pending")
    .get();
  const pendingDocuments = [...pendingSnapshot.docs].sort((left, right) =>
    String(left.get("queued_at") ?? "").localeCompare(
      String(right.get("queued_at") ?? ""),
    ),
  );
  if (pendingDocuments.length === 0) {
    return [];
  }

  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) {
    console.warn(
      "Telegram credentials are not configured. Queued Telegram offers remain pending; configure TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID to send them.",
    );
    return [];
  }

  const sentOffers = [];
  let failedOffers = 0;

  for (const [index, document] of pendingDocuments.entries()) {
    const offer = document.data();
    const attemptedAt = new Date().toISOString();

    try {
      await document.ref.update({
        attempts: FieldValue.increment(1),
        last_attempt_at: attemptedAt,
      });
      const messageId = await sendTelegramMessage(
        token,
        chatId,
        formatTelegramMessage(offer),
      );
      await document.ref.update({
        status: "sent",
        sent_at: new Date().toISOString(),
        telegram_message_id: messageId,
        last_error: FieldValue.delete(),
      });
      sentOffers.push(offer);
      console.log(`Sent Telegram offer for product ${document.id}.`);
    } catch (error) {
      failedOffers += 1;
      const message =
        error instanceof Error ? error.message : "Unexpected Telegram error.";
      console.error(`Telegram offer ${document.id} remains pending: ${message}`);
      try {
        await document.ref.update({ last_error: message.slice(0, 500) });
      } catch (updateError) {
        console.error(`Could not record the failure for offer ${document.id}:`, updateError);
      }
    }

    if (index < pendingDocuments.length - 1) {
      await new Promise((resolve) => setTimeout(resolve, 3_100));
    }
  }

  if (failedOffers > 0) {
    throw new Error(`${failedOffers} Telegram offer(s) remain pending for retry.`);
  }

  return sentOffers;
}

async function main() {
  if (!AFFILIATE_TOOL || !/^\d+$/.test(AFFILIATE_TOOL)) {
    throw new Error("MELI_AFFILIATE_TOOL must contain the affiliate tracking code.");
  }

  const products = await fetchProfileProducts({
    profileUrl: PROFILE_URL,
    affiliateTool: AFFILIATE_TOOL,
  });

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
  const telegramOutbox = firestore.collection("telegram_offer_outbox");
  const whatsappOutbox = firestore.collection("whatsapp_offer_outbox");
  const existingWhatsAppOffers = await whatsappOutbox.get();
  const queuedWhatsAppOfferIds = new Set(
    existingWhatsAppOffers.docs.map((document) => document.id),
  );
  const syncedAt = new Date().toISOString();
  const newProductIds = new Set(newProducts.map((product) => product.id));

  for (let offset = 0; offset < products.length; offset += 150) {
    const batch = firestore.batch();
    for (const product of products.slice(offset, offset + 150)) {
      batch.set(productsCollection.doc(product.id), {
        ...product,
        busca: [product.titulo, product.categoria ?? ""]
          .join(" ")
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "")
          .toLowerCase(),
        criado_em: existingProducts.get(product.id)?.criado_em ?? syncedAt,
      });

      if (newProductIds.has(product.id)) {
        batch.create(telegramOutbox.doc(product.id), {
          produto_id: product.id,
          titulo: product.titulo,
          preco: product.preco,
          link: product.link,
          status: "pending",
          queued_at: syncedAt,
          attempts: 0,
        });
      }

      if (!queuedWhatsAppOfferIds.has(product.id)) {
        batch.create(whatsappOutbox.doc(product.id), {
          produto_id: product.id,
          titulo: product.titulo,
          preco: product.preco,
          preco_promocional: product.preco_promocional ?? null,
          cupom: product.cupom ?? null,
          imagem: product.imagem,
          link: product.link,
          status: "pending",
          queued_at: syncedAt,
          attempts: 0,
        });
        queuedWhatsAppOfferIds.add(product.id);
      }
    }
    await batch.commit();
  }

  console.log(`Synced ${products.length} public profile products to Firebase.`);

  if (newProducts.length === 0) {
    console.log("No new products to publish.");
  } else {
    console.log(`Found ${newProducts.length} new products to publish:`);
    for (const product of newProducts) {
      console.log(`${product.id}: ${product.titulo} — ${product.preco ?? "sem preço"}`);
    }
  }

  const sentOffers = await sendPendingTelegramOffers(firestore);
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (summaryPath) {
    const summary = sentOffers.length === 0
      ? "## Ofertas no Telegram\n\nNenhuma oferta pendente foi enviada nesta sincronização.\n"
      : [
          "## Ofertas enviadas ao Telegram",
          "",
          ...sentOffers.map(
            (offer) => `- ${offer.titulo}${offer.preco ? ` — ${offer.preco}` : ""}`,
          ),
        ].join("\n");
    await appendFile(summaryPath, `${summary}\n`, "utf8");
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
