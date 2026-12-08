import { cert, getApps, initializeApp } from "firebase-admin/app";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import nextEnv from "@next/env";

import { getHighResolutionMercadoLivreImageUrl } from "./lib/mercadolivre-image.mjs";
import {
  formatInstagramCaption,
  getInstagramPublishingQuota,
  publishInstagramImage,
} from "./lib/instagram.mjs";

const { loadEnvConfig } = nextEnv;
loadEnvConfig(process.cwd());

const PUBLISH_INTERVAL_MS = 30 * 60 * 1_000;
const MAX_RETRY_INTERVAL_MS = 12 * 60 * 60 * 1_000;
const FIRESTORE_BATCH_SIZE = 150;
const DEFAULT_GRAPH_API_VERSION = "v27.0";

function getServiceAccount() {
  const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!serviceAccountJson) {
    throw new Error(
      "FIREBASE_SERVICE_ACCOUNT_JSON must contain the Firebase service account JSON.",
    );
  }

  try {
    return JSON.parse(serviceAccountJson);
  } catch {
    throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON is not valid JSON.");
  }
}

function getInstagramConfig() {
  const accessToken = process.env.INSTAGRAM_ACCESS_TOKEN?.trim();
  const instagramUserId = process.env.INSTAGRAM_USER_ID?.trim();
  const siteUrl = process.env.INSTAGRAM_SITE_URL?.trim();
  if (!accessToken || !instagramUserId || !siteUrl) {
    return null;
  }

  return {
    accessToken,
    apiVersion:
      process.env.INSTAGRAM_GRAPH_API_VERSION?.trim() ||
      DEFAULT_GRAPH_API_VERSION,
    instagramUserId,
    siteUrl,
  };
}

async function enqueueCatalogProducts(firestore) {
  const productsSnapshot = await firestore.collection("produtos").get();
  const outbox = firestore.collection("instagram_offer_outbox");
  const outboxSnapshot = await outbox.get();
  const queuedProductIds = new Set(
    outboxSnapshot.docs.map((document) => document.id),
  );
  const queuedAt = new Date().toISOString();
  const productsToQueue = [];
  let invalidProductCount = 0;

  for (const document of productsSnapshot.docs) {
    const product = document.data();
    if (
      typeof product.titulo !== "string" ||
      !product.titulo.trim() ||
      typeof product.imagem !== "string" ||
      !product.imagem.trim() ||
      typeof product.link !== "string" ||
      !product.link.trim()
    ) {
      invalidProductCount += 1;
      console.warn(
        `Product ${document.id} was not queued for Instagram because its title, image, or product link is missing.`,
      );
      continue;
    }
    if (queuedProductIds.has(document.id)) {
      continue;
    }

    productsToQueue.push({
      id: document.id,
      produto_id: document.id,
      titulo: product.titulo,
      preco: typeof product.preco === "string" ? product.preco : null,
      preco_valor:
        typeof product.preco_valor === "number" ? product.preco_valor : null,
      preco_promocional:
        typeof product.preco_promocional === "string"
          ? product.preco_promocional
          : null,
      cupom: typeof product.cupom === "string" ? product.cupom : null,
      imagem: product.imagem,
      link: typeof product.link === "string" ? product.link : "",
      queued_at: queuedAt,
      next_attempt_at: queuedAt,
      status: "pending",
      attempts: 0,
    });
    queuedProductIds.add(document.id);
  }

  for (
    let offset = 0;
    offset < productsToQueue.length;
    offset += FIRESTORE_BATCH_SIZE
  ) {
    const batch = firestore.batch();
    for (const product of productsToQueue.slice(
      offset,
      offset + FIRESTORE_BATCH_SIZE,
    )) {
      batch.create(outbox.doc(product.id), product);
    }
    await batch.commit();
  }

  if (productsToQueue.length > 0) {
    console.log(
      `Queued ${productsToQueue.length} existing product(s) for Instagram.`,
    );
  }
  if (invalidProductCount > 0) {
    console.warn(
      `${invalidProductCount} catalog product(s) could not be queued for Instagram.`,
    );
  }
}

function getPendingProducts(firestore) {
  return firestore
    .collection("instagram_offer_outbox")
    .where("status", "==", "pending")
    .get();
}

async function main() {
  const serviceAccount = getServiceAccount();
  if (getApps().length === 0) {
    initializeApp({ credential: cert(serviceAccount) });
  }

  const firestore = getFirestore();
  await enqueueCatalogProducts(firestore);

  const config = getInstagramConfig();
  if (!config) {
    console.warn(
      "Instagram publishing is not configured. Posts remain pending; set INSTAGRAM_ACCESS_TOKEN, INSTAGRAM_USER_ID, and INSTAGRAM_SITE_URL.",
    );
    return;
  }

  const pendingSnapshot = await getPendingProducts(firestore);
  const now = Date.now();
  const pendingDocuments = pendingSnapshot.docs
    .filter((document) => {
      const nextAttemptAt =
        document.get("next_attempt_at") ?? document.get("queued_at");
      const nextAttemptTime = Date.parse(nextAttemptAt);
      if (!Number.isFinite(nextAttemptTime)) {
        throw new Error(
          `Instagram outbox item ${document.id} has an invalid retry timestamp.`,
        );
      }
      return nextAttemptTime <= now;
    })
    .sort((left, right) =>
      String(left.get("queued_at") ?? "").localeCompare(
        String(right.get("queued_at") ?? ""),
      ),
    );
  if (pendingDocuments.length === 0) {
    console.log("No Instagram product posts are ready to publish.");
    return;
  }

  const stateRef = firestore
    .collection("instagram_publishing_state")
    .doc(config.instagramUserId);
  const stateSnapshot = await stateRef.get();
  const lastPublishedAt = stateSnapshot.get("last_published_at");
  if (lastPublishedAt !== undefined) {
    const lastPublishedTime = Date.parse(lastPublishedAt);
    if (!Number.isFinite(lastPublishedTime)) {
      throw new Error("Instagram publishing state contains an invalid timestamp.");
    }
    const nextAllowedTime = lastPublishedTime + PUBLISH_INTERVAL_MS;
    if (Date.now() < nextAllowedTime) {
      console.log(
        `Instagram publishing is rate-limited until ${new Date(nextAllowedTime).toISOString()}.`,
      );
      return;
    }
  }

  const quota = await getInstagramPublishingQuota(config);
  if (quota.usage >= quota.total) {
    console.log(
      `Instagram publishing quota reached (${quota.usage}/${quota.total}); queued posts will retry later.`,
    );
    return;
  }

  const document = pendingDocuments[0];
  const offer = document.data();
  const attemptedAt = new Date().toISOString();
  await document.ref.update({
    attempts: FieldValue.increment(1),
    last_attempt_at: attemptedAt,
  });

  let published;
  try {
    const imageUrl = getHighResolutionMercadoLivreImageUrl(
      offer.imagem,
      "jpeg",
    );
    const caption = formatInstagramCaption(offer, config.siteUrl);
    published = await publishInstagramImage({
      ...config,
      caption,
      imageUrl,
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unexpected Instagram error.";
    const attemptNumber =
      typeof offer.attempts === "number" && Number.isSafeInteger(offer.attempts)
        ? offer.attempts + 1
        : 1;
    const retryInterval = Math.min(
      MAX_RETRY_INTERVAL_MS,
      PUBLISH_INTERVAL_MS * 2 ** Math.min(attemptNumber - 1, 5),
    );
    try {
      await document.ref.update({
        last_error: message.slice(0, 500),
        next_attempt_at: new Date(Date.now() + retryInterval).toISOString(),
      });
    } catch (updateError) {
      console.error(
        `Could not record the Instagram failure for product ${document.id}:`,
        updateError,
      );
    }
    console.error(
      `Instagram post for product ${document.id} remains pending: ${message}`,
    );
    throw error;
  }

  const sentAt = new Date().toISOString();
  const sentFields = {
    status: "sent",
    sent_at: sentAt,
    instagram_container_id: published.containerId,
    instagram_media_id: published.mediaId,
    last_error: FieldValue.delete(),
    next_attempt_at: FieldValue.delete(),
  };
  try {
    const batch = firestore.batch();
    batch.update(document.ref, sentFields);
    batch.set(stateRef, { last_published_at: sentAt }, { merge: true });
    await batch.commit();
  } catch (error) {
    console.error(
      `Instagram published product ${document.id}, but Firebase could not save the post state; attempting recovery to prevent a duplicate.`,
      error,
    );
    try {
      await document.ref.update(sentFields);
      await stateRef.set({ last_published_at: sentAt }, { merge: true });
    } catch (recoveryError) {
      console.error(
        `Could not reconcile the already-published Instagram post for product ${document.id}; check Instagram and Firestore before retrying.`,
        recoveryError,
      );
      throw recoveryError;
    }
    throw error;
  }
  console.log(`Published Instagram post for product ${document.id}.`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
