import * as cheerio from "cheerio";
import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import nextEnv from "@next/env";
import { readFile } from "node:fs/promises";

import { getCouponWhatsAppState } from "./lib/whatsapp.mjs";

const { loadEnvConfig } = nextEnv;
loadEnvConfig(process.cwd());

const COUPON_STORES = JSON.parse(
  await readFile(
    new URL("../src/lib/coupon-stores.json", import.meta.url),
    "utf8",
  ),
);
const MAX_HTML_SIZE = 5 * 1024 * 1024;
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36";
const isDryRun = process.argv.includes("--dry-run");

function parseCoupons(html, store) {
  const $ = cheerio.load(html);
  const coupons = [];
  $(".offer-cpn[data-offer-id][data-offer-code]").each((_, card) => {
    const element = $(card);
    const sourceId = element.attr("data-offer-id")?.trim() ?? "";
    const code = element.attr("data-offer-code")?.trim() ?? "";
    const title =
      element.attr("data-offer-title")?.trim() ??
      element.find(".offer-cpn__title").first().text().trim();

    if (
      !/^\d+$/.test(sourceId) ||
      !/^[A-Za-z0-9_-]{2,64}$/.test(code) ||
      !title
    ) {
      return;
    }

    coupons.push({
      id: `${store.id}-${sourceId}`,
      title: title.slice(0, 300),
      code,
      rules: element
        .find(".cpn-layout__rules")
        .first()
        .text()
        .trim()
        .slice(0, 1000),
    });
  });

  if (coupons.length === 0) {
    throw new Error("No coupons found; existing Firestore data was left unchanged.");
  }
  if (new Set(coupons.map((coupon) => coupon.id)).size !== coupons.length) {
    throw new Error("The source returned duplicate coupons.");
  }

  return coupons;
}

async function fetchStoreCoupons(store) {
  const response = await fetch(store.url, {
    headers: {
      "Accept-Language": "pt-BR,pt;q=0.9",
      "User-Agent": USER_AGENT,
    },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    throw new Error(`The source returned HTTP ${response.status}.`);
  }
  if (new URL(response.url || store.url).hostname !== "www.meliuz.com.br") {
    throw new Error("The source redirected to an unexpected host.");
  }

  const html = await response.text();
  if (Buffer.byteLength(html) > MAX_HTML_SIZE) {
    throw new Error("The source response exceeded the size limit.");
  }
  return parseCoupons(html, store);
}

async function writeStoreCoupons(firestore, store, coupons) {
  const collection = firestore.collection("cupons");
  const currentSnapshot = await collection
    .where("loja_id", "==", store.id)
    .get();
  const currentIds = new Set(coupons.map((coupon) => coupon.id));
  const existingDocuments = new Map(
    currentSnapshot.docs.map((document) => [document.id, document]),
  );
  const updatedAt = new Date().toISOString();
  const writes = [];

  for (const document of currentSnapshot.docs) {
    if (!currentIds.has(document.id) && document.get("ativo") === true) {
      writes.push({
        type: "update",
        reference: document.ref,
        data: { ativo: false, atualizado_em: updatedAt },
      });
    }
  }
  for (const coupon of coupons) {
    const existingDocument = existingDocuments.get(coupon.id);
    const data = {
      loja_id: store.id,
      loja_nome: store.name,
      loja_url: store.storeUrl,
      pagina_meliuz: store.url,
      titulo: coupon.title,
      codigo: coupon.code,
      regras: coupon.rules,
      ativo: true,
      atualizado_em: updatedAt,
      ...getCouponWhatsAppState(existingDocument?.data(), updatedAt),
    };

    writes.push({
      type: "set",
      reference: collection.doc(coupon.id),
      data,
    });
  }

  for (let offset = 0; offset < writes.length; offset += 450) {
    const batch = firestore.batch();
    for (const write of writes.slice(offset, offset + 450)) {
      if (write.type === "update") {
        batch.update(write.reference, write.data);
      } else {
        batch.set(write.reference, write.data);
      }
    }
    await batch.commit();
  }
}

async function main() {
  const results = await Promise.all(
    COUPON_STORES.map(async (store) => {
      try {
        return { store, coupons: await fetchStoreCoupons(store), error: null };
      } catch (error) {
        return {
          store,
          coupons: [],
          error:
            error instanceof Error ? error.message : "Unexpected source error.",
        };
      }
    }),
  );
  let hasErrors = false;

  if (isDryRun) {
    for (const result of results) {
      if (result.error) {
        hasErrors = true;
        console.error(`${result.store.name}: ${result.error}`);
      } else {
        console.log(`${result.store.name}: found ${result.coupons.length} coupons.`);
      }
    }
    if (hasErrors) {
      process.exitCode = 1;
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

  for (const result of results) {
    if (result.error) {
      hasErrors = true;
      console.error(`Could not sync ${result.store.name}: ${result.error}`);
      continue;
    }

    try {
      await writeStoreCoupons(firestore, result.store, result.coupons);
      console.log(
        `Synced ${result.coupons.length} ${result.store.name} coupons to Firebase.`,
      );
    } catch (error) {
      hasErrors = true;
      console.error(`Could not sync ${result.store.name}:`, error);
    }
  }

  if (hasErrors) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
