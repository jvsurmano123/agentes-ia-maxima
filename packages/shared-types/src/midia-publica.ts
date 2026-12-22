import { z } from "zod";

/** Este pacote não carrega tipos de Node nem de navegador: só o necessário do `URL` global. */
const { URL } = globalThis as unknown as {
  URL: new (endereco: string) => { hostname: string; username: string; password: string };
};

/**
 * Regra única de endereço de mídia: só `https` em endereço público. Vale para toda mídia que a
 * plataforma manda o provedor buscar (`mediaUrl`, foto do número e dos grupos) ou busca ela mesma.
 * Aqui vale o endereço escrito; quem baixa a mídia também confere os IPs do nome (`baixarMidiaPublica`).
 */

/** Blocos IPv4 que não são internet pública: `[base, bits]`. */
const IPV4_NAO_PUBLICO: ReadonlyArray<readonly [string, number]> = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10], // CGNAT
  ["127.0.0.0", 8],
  ["169.254.0.0", 16], // link-local e metadados de nuvem
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reservado e broadcast
];

/** Sufixos que só existem em rede interna. */
const SUFIXOS_INTERNOS = ["localhost", "local", "internal", "intranet", "lan", "home", "corp", "private", "home.arpa"];

const numeroDoIpv4 = (ip: string): number => ip.split(".").reduce((total, parte) => total * 256 + Number(parte), 0);

function ipv4Publico(ip: string): boolean {
  const valor = numeroDoIpv4(ip);
  return !IPV4_NAO_PUBLICO.some(([base, bits]) => {
    const tamanho = 2 ** (32 - bits);
    return Math.floor(valor / tamanho) === Math.floor(numeroDoIpv4(base) / tamanho);
  });
}

/** Os dois primeiros grupos bastam: só `2000::/3` é internet pública, menos os blocos especiais. */
function ipv6Publico(ip: string): boolean {
  const [g0 = "", g1 = ""] = ip.split(":");
  const primeiro = Number.parseInt(g0 || "0", 16);
  const segundo = Number.parseInt(g1 || "0", 16);
  if (primeiro < 0x2000 || primeiro > 0x3fff) return false; // loopback, IPv4 mapeado, NAT64, ULA, link-local, multicast
  if (primeiro === 0x2001 && (segundo < 0x0200 || segundo === 0x0db8)) return false; // Teredo, ORCHID, documentação
  if (primeiro === 0x2002) return false; // 6to4 carrega um IPv4 dentro
  return !(primeiro === 0x3fff && segundo < 0x1000); // documentação
}

/** IP literal da internet pública, como o DNS devolve. IPv4 mapeado em IPv6 não conta. */
export const ehIpPublico = (ip: string): boolean => (ip.includes(":") ? ipv6Publico(ip) : /^\d+\.\d+\.\d+\.\d+$/.test(ip) && ipv4Publico(ip));

function hostPublico(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.+$/, "");
  if (host.startsWith("[")) return ipv6Publico(host.slice(1, -1));
  // O parser de URL já devolve decimal, hexadecimal e octal no formato de quatro números.
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return ipv4Publico(host);
  if (!host.includes(".")) return false;
  return !SUFIXOS_INTERNOS.some((sufixo) => host === sufixo || host.endsWith(`.${sufixo}`));
}

/** `true` quando o endereço é `https`, público e sem usuário ou senha embutidos. */
export function ehUrlDeMidiaPublica(endereco: string): boolean {
  // Espaço, controle e barra invertida são lidos de formas diferentes por cada cliente HTTP.
  if (/[\s\\]|\p{Cc}/u.test(endereco) || !/^https:\/\/[^/]/i.test(endereco)) return false;
  let url: InstanceType<typeof URL>;
  try {
    url = new URL(endereco);
  } catch {
    return false;
  }
  return !url.username && !url.password && hostPublico(url.hostname);
}

export const MENSAGEM_MIDIA_RECUSADA = "A mídia precisa estar em um endereço https público.";

/** Campo de URL de mídia para os contratos Zod. */
export const UrlDeMidiaPublicaSchema = z.string().refine(ehUrlDeMidiaPublica, MENSAGEM_MIDIA_RECUSADA);

/** Lança se o endereço não puder ser usado. A mensagem não repete o endereço. */
export function exigirUrlDeMidiaPublica(endereco: string): string {
  if (!ehUrlDeMidiaPublica(endereco)) throw new Error(MENSAGEM_MIDIA_RECUSADA);
  return endereco;
}
