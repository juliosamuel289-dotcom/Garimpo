"use client";

import { useState } from "react";

type ShareProductButtonProps = {
  productId: string;
  title: string;
  price: string | null;
  productUrl: string | null;
};

export function ShareProductButton({
  productId,
  title,
  price,
  productUrl,
}: ShareProductButtonProps) {
  const [message, setMessage] = useState("");

  function shareOnWhatsApp() {
    const productPageUrl = `${window.location.origin}/produto/${encodeURIComponent(productId)}`;
    const message = [
      title,
      price ? `Preço: ${price}` : null,
      productPageUrl,
      productUrl ? `Oferta: ${productUrl}` : null,
    ]
      .filter(Boolean)
      .join("\n");

    const openedWindow = window.open(
      `https://wa.me/?text=${encodeURIComponent(message)}`,
      "_blank",
      "noopener,noreferrer",
    );

    setMessage(
      openedWindow
        ? ""
        : "Não foi possível abrir o WhatsApp. Permita pop-ups ou copie o link da página.",
    );
  }

  return (
    <>
    <button
      className="share-button"
      type="button"
      onClick={shareOnWhatsApp}
      aria-label={`Compartilhar ${title} pelo WhatsApp`}
    >
      WhatsApp
    </button>
    {message ? (
      <span className="share-message" role="status" aria-live="polite">
        {message}
      </span>
    ) : null}
    </>
  );
}
