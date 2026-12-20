"use client";

import { useState, type KeyboardEvent } from "react";
import { X } from "lucide-react";
import { adicionarTags } from "@/lib/studio";

export function TagInput({
  id,
  value,
  onChange,
  placeholder,
  disabled = false,
  sugestoes = [],
}: {
  id: string;
  value: string[];
  onChange: (tags: string[]) => void;
  placeholder?: string;
  disabled?: boolean;
  sugestoes?: readonly string[];
}) {
  const [rascunho, setRascunho] = useState("");
  const listaId = sugestoes.length > 0 ? `${id}-sugestoes` : undefined;

  function confirmar() {
    if (!rascunho.trim()) return;
    onChange(adicionarTags(value, rascunho));
    setRascunho("");
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter" || event.key === ",") {
      event.preventDefault();
      confirmar();
    } else if (event.key === "Backspace" && rascunho.length === 0 && value.length > 0) {
      onChange(value.slice(0, -1));
    }
  }

  return (
    <div className={`tag-input${disabled ? " is-disabled" : ""}`}>
      {value.map((tag) => (
        <span className="tag" key={tag}>
          {tag}
          {!disabled ? (
            <button
              type="button"
              
              onClick={() => onChange(value.filter((item) => item !== tag))}
              aria-label={`Remover ${tag}`}
            >
              <X size={11} />
            </button>
          ) : null}
        </span>
      ))}
      {!disabled ? (
        <>
          <input
            id={id}
            list={listaId}
            value={rascunho}
            onChange={(event) => setRascunho(event.target.value)}
            onKeyDown={onKeyDown}
            onBlur={confirmar}
            placeholder={value.length === 0 ? placeholder : "Adicionar…"}
          />
          {listaId ? (
            <datalist id={listaId}>
              {sugestoes.map((sugestao) => (
                <option key={sugestao} value={sugestao} />
              ))}
            </datalist>
          ) : null}
        </>
      ) : value.length === 0 ? (
        <span className="text-3">Nenhuma</span>
      ) : null}
    </div>
  );
}
