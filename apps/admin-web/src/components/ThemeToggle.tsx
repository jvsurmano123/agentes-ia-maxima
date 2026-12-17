"use client";

import { useCallback, useEffect, useState } from "react";

export type Tema = "light" | "dark";
export const THEME_STORAGE_KEY = "maxima.admin.theme";

/** Script inline (antes da hidratação) que aplica o tema salvo sem flash. */
export const THEME_BOOT_SCRIPT = `try{var t=localStorage.getItem("${THEME_STORAGE_KEY}");if(t==="dark"){document.documentElement.dataset.theme="dark"}}catch(e){}`;

function temaAtual(): Tema {
  if (typeof document === "undefined") return "light";
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

/** Linear Light por padrão + Dark opcional persistido em localStorage. */
export function useTheme(): { theme: Tema; toggle: () => void; setTheme: (tema: Tema) => void } {
  const [theme, setThemeState] = useState<Tema>("light");

  useEffect(() => {
    setThemeState(temaAtual());
  }, []);

  const setTheme = useCallback((tema: Tema) => {
    if (tema === "dark") document.documentElement.dataset.theme = "dark";
    else delete document.documentElement.dataset.theme;
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, tema);
    } catch {
      // armazenamento indisponível — tema vale só nesta sessão
    }
    setThemeState(tema);
  }, []);

  const toggle = useCallback(() => setTheme(temaAtual() === "dark" ? "light" : "dark"), [setTheme]);

  return { theme, toggle, setTheme };
}
