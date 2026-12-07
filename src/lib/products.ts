import "server-only";

import { io } from "next/cache";
import type { DocumentData, DocumentSnapshot } from "firebase-admin/firestore";

import { getFirebaseFirestore } from "@/lib/firebase-admin";

export type Product = {
  id: string;
  titulo: string;
  link: string;
  imagem: string;
  preco: string | null;
  preco_valor: number | null;
  categoria: string | null;
  criado_em: string;
  busca: string;
};

export type ProductCatalogResult =
  | { status: "unconfigured" }
  | { status: "error" }
  | {
      status: "success";
      products: Product[];
      total: number;
      totalPages: number;
    };

function normalizeText(value: string) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function toProduct(document: DocumentSnapshot<DocumentData>): Product {
  const data = document.data() ?? {};
  return {
    id: document.id,
    titulo: typeof data.titulo === "string" ? data.titulo : "",
    link: typeof data.link === "string" ? data.link : "",
    imagem: typeof data.imagem === "string" ? data.imagem : "",
    preco: typeof data.preco === "string" ? data.preco : null,
    preco_valor: typeof data.preco_valor === "number" ? data.preco_valor : null,
    categoria: typeof data.categoria === "string" ? data.categoria : null,
    criado_em: typeof data.criado_em === "string" ? data.criado_em : "",
    busca: typeof data.busca === "string" ? data.busca : "",
  };
}

export async function getProductCatalog({
  page,
  pageSize,
  query,
}: {
  page: number;
  pageSize: number;
  query: string;
}): Promise<ProductCatalogResult> {
  await io();
  try {
    const firestore = getFirebaseFirestore();
    if (!firestore) {
      return { status: "unconfigured" };
    }

    const snapshot = await firestore
      .collection("produtos")
      .orderBy("criado_em", "desc")
      .get();
    const searchTerms = normalizeText(query).split(/\s+/).filter(Boolean);
    const matchingProducts = snapshot.docs
      .map(toProduct)
      .filter((product) => {
        if (searchTerms.length === 0) {
          return true;
        }
        const searchableText = normalizeText(
          `${product.titulo} ${product.categoria ?? ""} ${product.busca}`,
        );
        return searchTerms.every((term) => searchableText.includes(term));
      });

    const total = matchingProducts.length;
    const start = (page - 1) * pageSize;
    return {
      status: "success",
      products: matchingProducts.slice(start, start + pageSize),
      total,
      totalPages: Math.ceil(total / pageSize),
    };
  } catch (error) {
    console.error("Firebase product catalog query failed:", error);
    return { status: "error" };
  }
}

export async function getProductById(id: string): Promise<Product | null> {
  try {
    const firestore = getFirebaseFirestore();
    if (!firestore) {
      return null;
    }

    const snapshot = await firestore.collection("produtos").doc(id).get();
    return snapshot.exists ? toProduct(snapshot) : null;
  } catch (error) {
    console.error("Firebase shared product query failed:", error);
    return null;
  }
}