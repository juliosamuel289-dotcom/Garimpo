import "server-only";

import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";

export function getFirebaseFirestore() {
  const existingApp = getApps()[0];
  if (existingApp) {
    return getFirestore(existingApp);
  }

  const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!serviceAccountJson) {
    return null;
  }

  const serviceAccount = JSON.parse(serviceAccountJson);
  const app = initializeApp({ credential: cert(serviceAccount) });
  return getFirestore(app);
}