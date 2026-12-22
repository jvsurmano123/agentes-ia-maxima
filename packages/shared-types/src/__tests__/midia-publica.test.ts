import { describe, expect, it } from "vitest";
import { OutboundChannelMessageSchema, PerfilNumeroRequestSchema, ehUrlDeMidiaPublica } from "../index.js";

const RECUSADAS = [
  // Outros protocolos
  "http://exemplo.com/a.pdf", "javascript:alert(1)", "file:///etc/hosts", "data:text/plain;base64,YQ==", "ftp://exemplo.com/a",
  "blob:https://exemplo.com/1", "//exemplo.com/a.pdf", "https:exemplo.com", "https:///exemplo.com", "", "exemplo.com/a.pdf",
  // Nomes internos, inclusive com ponto final e caixa alta
  "https://localhost/a", "https://localhost:3000/a", "https://LOCALHOST./a", "https://app.localhost/a", "https://waha/a",
  "https://impressora.local/a", "https://impressora.local./a", "https://servico.internal/a", "https://metadata.google.internal/a",
  "https://roteador.lan/a", "https://nas.home.arpa/a", "https://portal.corp/a", "https://portal.intranet/a",
  // IPv4: privado, loopback, link-local e metadados, CGNAT, multicast, reservado, documentação
  "https://10.0.0.1/a", "https://10.255.255.255/a", "https://172.16.0.1/a", "https://172.31.255.254/a", "https://192.168.1.1/a",
  "https://127.0.0.1/a", "https://127.0.0.1./a", "https://127.9.9.9/a", "https://0.0.0.0/a", "https://169.254.169.254/latest",
  "https://100.64.0.1/a", "https://100.127.255.254/a", "https://100.100.100.200/a", "https://224.0.0.1/a", "https://239.255.255.250/a",
  "https://240.0.0.1/a", "https://255.255.255.255/a", "https://198.18.0.1/a", "https://192.0.2.1/a", "https://192.0.0.8/a",
  // Formas que o parser de URL normaliza
  "https://2130706433/a", "https://0x7f000001/a", "https://0x7f.1/a", "https://0177.0.0.1/a", "https://127.1/a", "https://%31%32%37.0.0.1/a",
  "https://2852039166/a", "https://１２７.0.0.1/a",
  // IPv6
  "https://[::1]/a", "https://[::]/a", "https://[::ffff:127.0.0.1]/a", "https://[::ffff:a9fe:a9fe]/a", "https://[::ffff:8.8.8.8]/a",
  "https://[::127.0.0.1]/a", "https://[64:ff9b::a00:1]/a", "https://[fc00::1]/a", "https://[fd00:ec2::254]/a", "https://[fe80::1]/a",
  "https://[ff02::1]/a", "https://[2001:db8::1]/a", "https://[2001::1]/a", "https://[2002:7f00:1::1]/a", "https://[3fff::1]/a",
  // Credenciais e escrita ambígua
  "https://usuario@exemplo.com/a", "https://usuario:senha@exemplo.com/a", "https://exemplo.com\\@127.0.0.1/a",
  "https:\\\\exemplo.com/a", " https://exemplo.com/a", "https://exemplo.com/a b", "https://exem\tplo.com/a", "https://exemplo.com/a\n",
];

const ACEITAS = [
  "https://exemplo.com/arquivo.pdf", "https://EXEMPLO.com./arquivo.pdf", "https://cdn.exemplo.com:8443/a.png?token=1&x=a%20b",
  "https://projeto.supabase.co/storage/v1/object/sign/a/b.pdf?token=x.y.z", "https://8.8.8.8/a", "https://172.32.0.1/a",
  "https://100.128.0.1/a", "https://192.169.0.1/a", "https://[2606:4700:4700::1111]/a", "https://local.exemplo.com/a",
  "https://internal.exemplo.com/a", "https://localhost.exemplo.com/a", "https://exemplo.com/http://127.0.0.1",
];

describe("mídia só de https público", () => {
  it.each(RECUSADAS)("recusa %j", (url) => {
    expect(ehUrlDeMidiaPublica(url)).toBe(false);
    expect(OutboundChannelMessageSchema.safeParse({ sessionId: "s", chatId: "c", text: "t", mediaUrl: url }).success).toBe(false);
  });

  it.each(ACEITAS)("aceita %j", (url) => {
    expect(ehUrlDeMidiaPublica(url)).toBe(true);
    expect(OutboundChannelMessageSchema.parse({ sessionId: "s", chatId: "c", text: "t", mediaUrl: url }).mediaUrl).toBe(url);
  });

  it("a foto do número segue a mesma regra", () => {
    const foto = (fotoUrl: string) => PerfilNumeroRequestSchema.safeParse({ nome: "Max", fotoUrl }).success;
    expect(foto(" https://cdn.exemplo.com/max.png ")).toBe(true);
    expect(foto("https://192.168.0.10/max.png")).toBe(false);
    expect(foto("http://cdn.exemplo.com/max.png")).toBe(false);
  });
});
