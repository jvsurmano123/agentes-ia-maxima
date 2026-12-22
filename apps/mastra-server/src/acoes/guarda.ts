import type { MaximaServerConfig } from "../config.js";

/**
 * Onde ficam os arquivos de prova. Só o servidor lê e grava: não há endereço público nem assinado, e nada aqui
 * apaga. Quem chama confere antes, no banco, se a prova é da Organização: a chave de serviço passa por cima do RLS.
 */
export interface GuardaDeProvas {
  /** Gravar de novo a mesma chave é inofensivo: ela vem do conteúdo. */
  salvar(chave: string, bytes: Uint8Array, mime: string): Promise<void>;
  /** `null` = não existe. */
  ler(chave: string): Promise<Uint8Array | null>;
}

/** Sem nome, telefone nem nome original do arquivo. */
export const chaveDaProva = (organizationId: string, sha256: string): string => `org/${organizationId}/provas/${sha256}`;

export function criarGuardaMemoria(): GuardaDeProvas {
  const arquivos = new Map<string, Uint8Array>();
  return {
    salvar: async (chave, bytes) => void arquivos.set(chave, bytes.slice()),
    ler: async (chave) => arquivos.get(chave)?.slice() ?? null,
  };
}

export interface GuardaSupabaseOpcoes {
  /** Endereço do projeto, `https://<ref>.supabase.co`. */
  endereco: string;
  /** Chave de serviço (`sb_secret_...` ou a antiga). Só no servidor. */
  chave: string;
  bucket: string;
  fetch?: typeof fetch;
  prazoMs?: number;
}

/** Bucket privado do Supabase, pela API REST do Storage. */
export function criarGuardaSupabase({ endereco, chave, bucket, fetch: buscar = fetch, prazoMs = 20_000 }: GuardaSupabaseOpcoes): GuardaDeProvas {
  const base = new URL("/storage/v1/", endereco);
  if (base.protocol !== "https:") throw new Error("O endereço da guarda de provas precisa ser https.");
  const chamar = (caminho: string, init: RequestInit = {}) =>
    buscar(new URL(caminho, base).href, {
      ...init,
      headers: { ...init.headers, apikey: chave, Authorization: `Bearer ${chave}` },
      redirect: "error",
      signal: AbortSignal.timeout(prazoMs),
    });
  const objeto = (chaveDoArquivo: string) => [bucket, ...chaveDoArquivo.split("/")].map(encodeURIComponent).join("/");

  /** Bucket aberto por engano deixaria a foto pública: confere uma vez e recusa. */
  let conferido: Promise<void> | null = null;
  const conferir = async () => {
    const r = await chamar(`bucket/${encodeURIComponent(bucket)}`);
    const dados = r.ok ? ((await r.json()) as { public?: unknown }) : null;
    if (dados?.public !== false) throw new Error(`O local das provas não está pronto ou não é privado (HTTP ${r.status}).`);
  };

  return {
    async salvar(chaveDoArquivo, bytes, mime) {
      conferido ??= conferir();
      try {
        await conferido;
      } catch (erro) {
        conferido = null;
        throw erro;
      }
      const r = await chamar(`object/${objeto(chaveDoArquivo)}`, {
        method: "POST",
        headers: { "Content-Type": mime, "x-upsert": "true" },
        body: bytes.slice(),
      });
      await r.body?.cancel();
      if (!r.ok) throw new Error(`O arquivo de prova não foi guardado (HTTP ${r.status}).`);
    },
    async ler(chaveDoArquivo) {
      const r = await chamar(`object/authenticated/${objeto(chaveDoArquivo)}`);
      if (r.ok) return new Uint8Array(await r.arrayBuffer());
      // Versões antigas do Storage respondem 400 com o 404 dentro do corpo.
      const corpo = (await r.json().catch(() => null)) as { statusCode?: unknown } | null;
      if (r.status === 404 || String(corpo?.statusCode) === "404") return null;
      throw new Error(`O arquivo de prova não foi lido (HTTP ${r.status}).`);
    },
  };
}

/**
 * A guarda que a configuração permite. Produção incompleta falha fechada: nada é guardado, a pessoa é avisada e a ação
 * não conclui, mas o servidor sobe. `aoFaltar` recebe só os nomes das variáveis.
 */
export function guardaDeProvasDe(
  { env, provas }: Pick<MaximaServerConfig, "env" | "provas">,
  { fetch: buscar, aoFaltar = (aviso) => console.warn(aviso) }: { fetch?: typeof fetch; aoFaltar?: (aviso: string) => void } = {},
): GuardaDeProvas {
  const { endereco, chave, bucket } = provas;
  if (endereco && chave && bucket) {
    try {
      return criarGuardaSupabase({ endereco, chave, bucket, ...(buscar ? { fetch: buscar } : {}) });
    } catch {
      return guardaFechada("SUPABASE_URL inválida", aoFaltar);
    }
  }
  if (env !== "production") return criarGuardaMemoria();
  const faltam = [!endereco && "SUPABASE_URL", !chave && "SUPABASE_SERVICE_ROLE_KEY", !bucket && "PROVAS_BUCKET"].filter(Boolean);
  return guardaFechada(`falta ${faltam.join(", ")}`, aoFaltar);
}

function guardaFechada(motivo: string, aoFaltar: (aviso: string) => void): GuardaDeProvas {
  aoFaltar(`[acoes] Provas com arquivo não são guardadas: ${motivo}.`);
  const recusar = () => Promise.reject(new Error("A guarda de provas não está configurada."));
  return { salvar: recusar, ler: recusar };
}
