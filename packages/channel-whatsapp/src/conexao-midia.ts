/**
 * Conexão HTTPS usada para baixar mídia: liga só nos IPs que o chamador já conferiu, sem consultar o
 * DNS de novo. O nome continua valendo para o certificado e para o cabeçalho `Host`.
 */
import { request } from "node:https";
import type { LookupFunction } from "node:net";
import { Readable } from "node:stream";
import type { ReadableStream as FluxoWeb } from "node:stream/web";
import type { EnderecoResolvido } from "./enderecos.js";

/** `enderecos` são os IPs conferidos. Quem implementa outra busca precisa ligar só neles. */
export type BuscaDeMidia = (url: string, init?: RequestInit, enderecos?: readonly EnderecoResolvido[]) => Promise<Response>;

/** Há site que recusa pedido sem `User-Agent`. O valor não diz quem somos. */
const AGENTE = "Mozilla/5.0 (compatible)";
const SEM_CORPO = new Set([204, 205, 304]);

/** `ca` serve para o teste usar um servidor próprio. */
export function criarBuscaDeMidia(opcoes: { ca?: string } = {}): BuscaDeMidia {
  return (url, init = {}, enderecos = []) =>
    new Promise((resolve, reject) => {
      const primeiro = enderecos[0];
      if (!primeiro) {
        reject(new Error("A conexão de mídia precisa de um endereço conferido."));
        return;
      }
      const lookup: LookupFunction = (_nome, options, pronto) => {
        if (options.all) pronto(null, enderecos.map(({ address, family }) => ({ address, family })));
        else pronto(null, primeiro.address, primeiro.family);
      };
      const pedido = request(
        url,
        {
          method: "GET",
          // Sem agente compartilhado: uma conexão reaproveitada poderia estar em outro IP.
          agent: false,
          lookup,
          headers: { accept: "*/*", "accept-encoding": "identity", "user-agent": AGENTE },
          ...(init.signal ? { signal: init.signal } : {}),
          ...(opcoes.ca ? { ca: opcoes.ca } : {}),
        },
        (recebida) => {
          try {
            const status = recebida.statusCode ?? 0;
            const headers = new Headers();
            for (const [nome, valor] of Object.entries(recebida.headers)) {
              if (valor !== undefined) headers.set(nome, Array.isArray(valor) ? valor.join(", ") : valor);
            }
            const vazia = SEM_CORPO.has(status);
            const resposta = new Response(vazia ? null : (Readable.toWeb(recebida) as FluxoWeb<Uint8Array> as unknown as ReadableStream), { status, headers });
            if (vazia) recebida.destroy();
            resolve(resposta);
          } catch (error) {
            recebida.destroy();
            reject(error);
          }
        },
      );
      pedido.on("error", reject);
      pedido.end();
    });
}

export const buscarNoEnderecoConferido = criarBuscaDeMidia();
