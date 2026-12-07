"use client";

import { useState } from "react";

export function CopyCouponButton({ code }: { code: string }) {
  const [message, setMessage] = useState("");

  async function copyCode() {
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error("Clipboard API unavailable");
      }
      await navigator.clipboard.writeText(code);
      setMessage("Código copiado.");
    } catch {
      const textarea = document.createElement("textarea");
      textarea.value = code;
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      document.body.appendChild(textarea);
      textarea.select();

      try {
        document.execCommand("copy");
        setMessage("Código copiado.");
      } catch {
        setMessage("Não foi possível copiar. Selecione o código manualmente.");
      } finally {
        textarea.remove();
      }
    }
  }

  return (
    <div className="coupon-copy">
      <button className="coupon-copy-button" type="button" onClick={copyCode}>
        Copiar código
      </button>
      <span className="coupon-copy-message" role="status" aria-live="polite">
        {message}
      </span>
    </div>
  );
}
