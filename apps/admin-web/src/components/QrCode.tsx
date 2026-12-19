"use client";

import { useEffect, useState } from "react";
import QRCode from "qrcode";

/**
 * Renderiza QR Code real e escaneável pelo WhatsApp:
 * - Se `value` já for uma imagem (`data:image/...` ou `https://...`), renderiza `<img>` direto.
 * - Se `value` for uma string QR bruta (ex.: `2@...`), gera o QR Code real em data URL via `qrcode`.
 */
export function QrCode({
  value,
  sessionName,
}: {
  value: string;
  sessionName?: string;
}) {
  const isImageUrl = /^(data:image\/|https?:\/\/)/.test(value);
  const [generatedUrl, setGeneratedUrl] = useState<string | null>(null);

  useEffect(() => {
    if (isImageUrl || !value) {
      setGeneratedUrl(null);
      return;
    }
    let active = true;
    void QRCode.toDataURL(value, {
      width: 280,
      margin: 2,
      errorCorrectionLevel: "M",
      color: { dark: "#0D1B16", light: "#FFFFFF" },
    })
      .then((url) => {
        if (active) setGeneratedUrl(url);
      })
      .catch(() => {
        if (active) setGeneratedUrl(null);
      });
    return () => {
      active = false;
    };
  }, [value, isImageUrl]);

  const src = isImageUrl ? value : generatedUrl;
  const alt = `QR Code de pareamento${sessionName ? ` da sessão ${sessionName}` : ""}`;

  if (src) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img className="qr-image" src={src} alt={alt} />
    );
  }

  return (
    <div className="qr-image" role="img" aria-label={alt} style={{ display: "grid", placeItems: "center", fontSize: 12 }}>
      Gerando QR…
    </div>
  );
}
