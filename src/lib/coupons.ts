import "server-only";

import { io } from "next/cache";
import type { DocumentData, DocumentSnapshot } from "firebase-admin/firestore";

import couponStores from "@/lib/coupon-stores.json";
import { getFirebaseFirestore } from "@/lib/firebase-admin";

export const COUPON_STORES = couponStores;

export type Coupon = {
  id: string;
  title: string;
  code: string;
  rules: string;
};

export type CouponStoreResult = {
  store: (typeof COUPON_STORES)[number];
  coupons: Coupon[];
  error: string | null;
};

function toCoupon(
  document: DocumentSnapshot<DocumentData>,
): { storeId: string; coupon: Coupon } | null {
  const data = document.data() ?? {};
  if (
    typeof data.loja_id !== "string" ||
    typeof data.titulo !== "string" ||
    typeof data.codigo !== "string" ||
    typeof data.regras !== "string"
  ) {
    console.error(`Ignoring malformed Firestore coupon document: ${document.id}`);
    return null;
  }

  return {
    storeId: data.loja_id,
    coupon: {
      id: document.id,
      title: data.titulo,
      code: data.codigo,
      rules: data.regras,
    },
  };
}

export async function getCouponsFromFirestore(): Promise<CouponStoreResult[]> {
  await io();
  try {
    const firestore = getFirebaseFirestore();
    if (!firestore) {
      throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON is not configured.");
    }

    const snapshot = await firestore
      .collection("cupons")
      .where("ativo", "==", true)
      .get();
    const couponsByStore: Record<string, Coupon[]> = Object.fromEntries(
      COUPON_STORES.map((store) => [store.id, []]),
    );

    for (const document of snapshot.docs) {
      const result = toCoupon(document);
      if (!result) {
        continue;
      }

      const coupons = couponsByStore[result.storeId];
      if (!coupons) {
        console.error(
          `Ignoring Firestore coupon with unknown store: ${document.id}`,
        );
        continue;
      }
      coupons.push(result.coupon);
    }

    return COUPON_STORES.map((store) => ({
      store,
      coupons: couponsByStore[store.id],
      error: null,
    }));
  } catch (error) {
    console.error("Firebase coupon catalog query failed:", error);
    return COUPON_STORES.map((store) => ({
      store,
      coupons: [],
      error: "Não foi possível carregar os cupons do Firebase agora.",
    }));
  }
}
