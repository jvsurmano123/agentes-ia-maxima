/**
 * Resolução de nome antes de uma requisição do servidor. Um lugar só para o download de mídia
 * (exige IP público) e para os testes de conexão do Admin (recusam link-local e metadados).
 */
import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";

export interface EnderecoResolvido {
  address: string;
  family: number;
}

export type LookupLike = (hostname: string) => Promise<EnderecoResolvido[]>;

export const resolverPeloDns: LookupLike = (hostname) => dnsLookup(hostname, { all: true, verbatim: true });

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return null;
  return parts.reduce((total, parte) => total * 256 + parte, 0);
}

/** Endereço proibido para o teste de conexão (link-local/metadados/não roteável). */
export function isBlockedAddress(address: string): boolean {
  let ip = address.trim().toLowerCase().replace(/^\[|\]$/g, "");
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
  if (mapped) ip = mapped[1]!;
  // O mesmo endereço em hexadecimal, como o leitor de URL o escreve.
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(ip);
  if (hex) ip = [hex[1]!, hex[2]!].flatMap((p) => [Number.parseInt(p, 16) >> 8, Number.parseInt(p, 16) & 255]).join(".");
  if (isIP(ip) === 4) {
    const n = ipv4ToInt(ip);
    if (n === null) return true;
    if (Math.floor(n / 65_536) === 169 * 256 + 254) return true; // 169.254.0.0/16 (link-local + metadados)
    if (n < 16_777_216) return true; // 0.0.0.0/8
    if (ip === "100.100.100.200") return true; // metadados Alibaba Cloud
    return false;
  }
  if (isIP(ip) === 6) {
    if (ip === "::" || ip === "::0") return true;
    if (/^fe[89ab][0-9a-f]?:/.test(ip)) return true; // fe80::/10
    if (ip.startsWith("fd00:ec2::254")) return true; // metadados AWS (IPv6)
    return false;
  }
  return false;
}

export type HostResolvido = "ok" | "bloqueado" | "sem_dns";

/** Confere todos os IPs do host: basta um recusado para bloquear. IP escrito na URL não consulta o DNS. */
export async function conferirHost(hostname: string, recusado: (ip: string) => boolean, lookup: LookupLike = resolverPeloDns): Promise<HostResolvido> {
  return (await resolverHostConferido(hostname, recusado, lookup)).situacao;
}

/** Como `conferirHost`, e devolve os IPs conferidos, para a conexão usar exatamente eles. */
export async function resolverHostConferido(
  hostname: string,
  recusado: (ip: string) => boolean,
  lookup: LookupLike = resolverPeloDns,
): Promise<{ situacao: "ok"; enderecos: EnderecoResolvido[] } | { situacao: Exclude<HostResolvido, "ok"> }> {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  let resolvidos: EnderecoResolvido[];
  try {
    resolvidos = isIP(host) ? [{ address: host, family: isIP(host) }] : await lookup(host);
  } catch {
    return { situacao: "sem_dns" };
  }
  if (resolvidos.length === 0) return { situacao: "sem_dns" };
  const enderecos = resolvidos.map(({ address }) => ({ address, family: isIP(address) }));
  return enderecos.some(({ address, family }) => family === 0 || recusado(address)) ? { situacao: "bloqueado" } : { situacao: "ok", enderecos };
}
