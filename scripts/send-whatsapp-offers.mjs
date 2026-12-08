import { cert, getApps, initializeApp } from "firebase-admin/app";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import nextEnv from "@next/env";

import { getHighResolutionMercadoLivreImageUrl } from "./lib/mercadolivre-image.mjs";
import {
  formatWhatsAppCaption,
  formatWhatsAppCouponMessages,
  sendWhatsAppImage,
  sendWhatsAppText,
  WhatsAppApiError,
} from "./lib/whatsapp.mjs";

const { loadEnvConfig } = nextEnv;
loadEnvConfig(process.cwd());

const SEND_INTERVAL_MS = 3_100;

function getWhatsAppConfig() {
  const { WHATSAPP_API_URL, WHATSAPP_API_KEY, WHATSAPP_CHANNEL_ID } = process.env;
  if (!WHATSAPP_API_URL || !WHATSAPP_API_KEY || !WHATSAPP_CHANNEL_ID) {
    throw new Error(
      "WHATSAPP_API_URL, WHATSAPP_API_KEY, and WHATSAPP_CHANNEL_ID are required to send queued WhatsApp messages.",
    );
  }

  return {
    apiUrl: WHATSAPP_API_URL,
    apiKey: WHATSAPP_API_KEY,
    channelId: WHATSAPP_CHANNEL_ID,
  };
}

function waitBetweenMessages() {
  return new Promise((resolve) => setTimeout(resolve, SEND_INTERVAL_MS));
}

async function sendPendingWhatsAppOffers(firestore) {
  const pendingSnapshot = await firestore
    .collection("whatsapp_offer_outbox")
    .where("status", "==", "pending")
    .get();
  const pendingDocuments = [...pendingSnapshot.docs].sort((left, right) =>
    String(left.get("queued_at") ?? "").localeCompare(
      String(right.get("queued_at") ?? ""),
    ),
  );
  if (pendingDocuments.length === 0) {
    console.log("No WhatsApp offers are pending.");
    return { sentCount: 0, failedCount: 0, rateLimited: false };
  }

  const config = getWhatsAppConfig();
  let failedOffers = 0;
  let sentOffers = 0;
  let rateLimited = false;

  for (const [index, document] of pendingDocuments.entries()) {
    const offer = document.data();
    try {
      await document.ref.update({
        attempts: FieldValue.increment(1),
        last_attempt_at: new Date().toISOString(),
      });
      await sendWhatsAppImage({
        ...config,
        mediaUrl: getHighResolutionMercadoLivreImageUrl(offer.imagem),
        caption: formatWhatsAppCaption(offer),
      });
      await document.ref.update({
        status: "sent",
        sent_at: new Date().toISOString(),
        last_error: FieldValue.delete(),
      });
      sentOffers += 1;
      console.log(`Sent WhatsApp offer for product ${document.id}.`);
    } catch (error) {
      failedOffers += 1;
      const message =
        error instanceof Error ? error.message : "Unexpected WhatsApp error.";
      console.error(`WhatsApp offer ${document.id} remains pending: ${message}`);
      await document.ref.update({ last_error: message.slice(0, 500) });
      if (error instanceof WhatsAppApiError && error.status === 429) {
        rateLimited = true;
        break;
      }
    }

    if (index < pendingDocuments.length - 1) {
      await waitBetweenMessages();
    }
  }

  return {
    sentCount: sentOffers,
    failedCount: failedOffers,
    rateLimited,
  };
}

async function sendPendingWhatsAppCoupons(firestore, pauseBeforeFirstMessage) {
  const pendingSnapshot = await firestore
    .collection("cupons")
    .where("whatsapp_status", "==", "pending")
    .get();
  const pendingDocuments = [...pendingSnapshot.docs].sort((left, right) =>
    String(left.get("whatsapp_queued_at") ?? "").localeCompare(
      String(right.get("whatsapp_queued_at") ?? ""),
    ),
  );
  if (pendingDocuments.length === 0) {
    console.log("No WhatsApp coupon announcements are pending.");
    return { sentCount: 0, failedCount: 0, rateLimited: false };
  }

  const config = getWhatsAppConfig();
  const groups = new Map();
  const inactiveDocuments = [];
  const invalidDocuments = [];

  for (const document of pendingDocuments) {
    const coupon = document.data();
    if (coupon.ativo !== true) {
      inactiveDocuments.push(document);
      continue;
    }

    if (
      typeof coupon.loja_id !== "string" ||
      typeof coupon.loja_nome !== "string" ||
      typeof coupon.loja_url !== "string" ||
      typeof coupon.pagina_meliuz !== "string" ||
      typeof coupon.titulo !== "string" ||
      typeof coupon.codigo !== "string" ||
      typeof coupon.regras !== "string"
    ) {
      invalidDocuments.push(document);
      continue;
    }

    const group = groups.get(coupon.loja_id) ?? {
      store: {
        name: coupon.loja_nome,
        storeUrl: coupon.loja_url,
        url: coupon.pagina_meliuz,
      },
      coupons: [],
    };
    group.coupons.push({
      id: document.id,
      title: coupon.titulo,
      code: coupon.codigo,
      rules: coupon.regras,
    });
    groups.set(coupon.loja_id, group);
  }

  await Promise.all(
    inactiveDocuments.map((document) =>
      document.ref.update({
        whatsapp_status: "skipped",
        whatsapp_last_error: "Coupon is no longer active.",
      }),
    ),
  );
  if (inactiveDocuments.length > 0) {
    console.log(
      `Skipped ${inactiveDocuments.length} inactive WhatsApp coupon announcement(s).`,
    );
  }

  await Promise.all(
    invalidDocuments.map((document) =>
      document.ref.update({
        whatsapp_status: "failed",
        whatsapp_last_error: "Coupon data is incomplete or malformed.",
      }),
    ),
  );
  let failedCount = invalidDocuments.length;
  if (invalidDocuments.length > 0) {
    console.error(
      `Could not announce ${invalidDocuments.length} coupon(s) with incomplete Firestore data.`,
    );
  }

  const messageJobs = [];
  for (const group of groups.values()) {
    messageJobs.push(
      ...formatWhatsAppCouponMessages(group.store, group.coupons),
    );
  }
  const documentsById = new Map(
    pendingDocuments.map((document) => [document.id, document]),
  );
  let sentCount = 0;
  let rateLimited = false;

  for (const [index, message] of messageJobs.entries()) {
    if (pauseBeforeFirstMessage || index > 0) {
      await waitBetweenMessages();
      pauseBeforeFirstMessage = false;
    }

    const messageDocuments = message.couponIds.map((id) =>
      documentsById.get(id),
    );
    const attemptedAt = new Date().toISOString();
    await Promise.all(
      messageDocuments.map((document) =>
        document.ref.update({
          whatsapp_attempts: FieldValue.increment(1),
          whatsapp_last_attempt_at: attemptedAt,
        }),
      ),
    );

    try {
      await sendWhatsAppText({
        ...config,
        body: message.body,
      });
      const sentAt = new Date().toISOString();
      await Promise.all(
        messageDocuments.map((document) =>
          document.ref.update({
            whatsapp_status: "sent",
            whatsapp_sent_at: sentAt,
            whatsapp_last_error: FieldValue.delete(),
          }),
        ),
      );
      sentCount += messageDocuments.length;
      console.log(
        `Sent WhatsApp coupon digest for ${messageDocuments.length} coupon(s).`,
      );
    } catch (error) {
      failedCount += messageDocuments.length;
      const errorMessage =
        error instanceof Error ? error.message : "Unexpected WhatsApp error.";
      console.error(`WhatsApp coupon digest remains pending: ${errorMessage}`);
      await Promise.all(
        messageDocuments.map((document) =>
          document.ref.update({
            whatsapp_last_error: errorMessage.slice(0, 500),
          }),
        ),
      );
      if (error instanceof WhatsAppApiError && error.status === 429) {
        rateLimited = true;
        break;
      }
    }
  }

  return { sentCount, failedCount, rateLimited };
}

async function main() {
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
  const offers = await sendPendingWhatsAppOffers(firestore);
  const coupons = offers.rateLimited
    ? { sentCount: 0, failedCount: 0, rateLimited: true }
    : await sendPendingWhatsAppCoupons(firestore, offers.sentCount > 0);

  if (offers.rateLimited) {
    console.error(
      "Skipping coupon announcements because the WhatsApp API returned HTTP 429.",
    );
  }
  if (offers.failedCount > 0 || coupons.failedCount > 0) {
    throw new Error(
      `${offers.failedCount} product offer(s) and ${coupons.failedCount} coupon announcement(s) remain pending or failed.`,
    );
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
