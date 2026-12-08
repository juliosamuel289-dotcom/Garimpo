import { cert, getApps, initializeApp } from "firebase-admin/app";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import nextEnv from "@next/env";

import {
  formatWhatsAppCaption,
  sendWhatsAppImage,
  WhatsAppApiError,
} from "./lib/whatsapp.mjs";

const { loadEnvConfig } = nextEnv;
loadEnvConfig(process.cwd());

const SEND_INTERVAL_MS = 3_100;

function getWhatsAppConfig() {
  const { WHATSAPP_API_URL, WHATSAPP_API_KEY, WHATSAPP_CHANNEL_ID } = process.env;
  if (!WHATSAPP_API_URL || !WHATSAPP_API_KEY || !WHATSAPP_CHANNEL_ID) {
    throw new Error(
      "WHATSAPP_API_URL, WHATSAPP_API_KEY, and WHATSAPP_CHANNEL_ID are required to send queued offers.",
    );
  }

  return {
    apiUrl: WHATSAPP_API_URL,
    apiKey: WHATSAPP_API_KEY,
    channelId: WHATSAPP_CHANNEL_ID,
  };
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
    return;
  }

  const config = getWhatsAppConfig();
  let failedOffers = 0;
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
        mediaUrl: offer.imagem,
        caption: formatWhatsAppCaption(offer),
      });
      await document.ref.update({
        status: "sent",
        sent_at: new Date().toISOString(),
        last_error: FieldValue.delete(),
      });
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
      await new Promise((resolve) => setTimeout(resolve, SEND_INTERVAL_MS));
    }
  }

  if (failedOffers > 0) {
    const rateLimitMessage = rateLimited ? " Sending stopped after HTTP 429." : "";
    throw new Error(
      `${failedOffers} WhatsApp offer(s) remain pending for retry.${rateLimitMessage}`,
    );
  }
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

  await sendPendingWhatsAppOffers(getFirestore());
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
