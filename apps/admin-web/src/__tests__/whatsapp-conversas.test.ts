import { describe, expect, it, vi } from "vitest";
import { createApiClient } from "../lib/api";

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const CONV_ID = "22222222-2222-4222-8222-222222222222";
const MSG_ID = "33333333-3333-4333-8333-333333333333";

const SAMPLE_CONV = {
  id: CONV_ID,
  organizationId: ORG_ID,
  sessionName: "fazenda-01",
  chatId: "5511999991111@s.whatsapp.net",
  canal: "whatsapp_dm",
  titulo: "Carlos Pecuarista",
  contatoTelefone: "5511999991111",
  contatoNome: "Carlos Pecuarista",
  usuarioId: null,
  grupoId: null,
  riskProfile: "farm",
  totalMensagens: 2,
  totalTurnosAgente: 1,
  totalErros: 0,
  totalGuardrails: 0,
  ultimaMensagemPreview: "Plano ativo.",
  ultimoStatus: "respondido",
  ultimoAgenteId: "orquestrador",
  agentePausado: false,
  observacoesOperador: null,
  criadoEm: "2026-12-18T12:00:00.000Z",
  atualizadoEm: "2026-12-18T12:01:00.000Z",
};

const SAMPLE_MSG = {
  id: MSG_ID,
  conversaId: CONV_ID,
  ordem: 1,
  direcao: "outbound_operador",
  providerMessageId: "evo_1",
  correlationId: "corr-1",
  remetenteTelefone: null,
  remetenteNome: null,
  remetenteUsuarioId: null,
  texto: "Oi Carlos!",
  textoTranscrito: null,
  midia: null,
  statusExecucao: null,
  statusEntrega: "enviada",
  erroEntrega: null,
  agenteId: null,
  modeloUsado: null,
  latenciaMs: null,
  raioX: null,
  eventos: [],
  enviadoEm: "2026-12-18T12:01:00.000Z",
};

describe("AdminApiClient — Conversas WhatsApp", () => {
  it("lista, detalha, atualiza pausa/notas, responde manualmente e monta URL de exportação", async () => {
    const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/whatsapp-conversas?") && (!init?.method || init.method === "GET")) {
        return new Response(
          JSON.stringify({
            conversas: [SAMPLE_CONV],
            total: 1,
            metricas: {
              totalConversas: 1,
              totalMensagens: 2,
              totalTurnosAgente: 1,
              totalErros: 0,
              totalGuardrails: 0,
              totalPausadas: 0,
              latenciaMediaMs: 850,
              taxaEntregaPct: 100,
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith(`/whatsapp-conversas/${CONV_ID}`) && (!init?.method || init.method === "GET")) {
        return new Response(JSON.stringify({ ...SAMPLE_CONV, mensagens: [SAMPLE_MSG] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.endsWith(`/whatsapp-conversas/${CONV_ID}`) && init?.method === "PATCH") {
        return new Response(
          JSON.stringify({ ...SAMPLE_CONV, agentePausado: true, observacoesOperador: "Em atendimento" }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith(`/whatsapp-conversas/${CONV_ID}/responder`) && init?.method === "POST") {
        return new Response(
          JSON.stringify({ ok: true, conversa: { ...SAMPLE_CONV, totalMensagens: 3 }, mensagem: SAMPLE_MSG }),
          { status: 201, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
    });

    const client = createApiClient({ baseUrl: "/api/studio", fetchImpl: fetchMock as unknown as typeof fetch });

    const lista = await client.listWhatsappConversas(ORG_ID, { q: "Carlos", somenteComAlerta: true });
    expect(lista.ok).toBe(true);
    if (lista.ok) {
      expect(lista.data.total).toBe(1);
      expect(lista.data.metricas.latenciaMediaMs).toBe(850);
    }

    const det = await client.getWhatsappConversa(ORG_ID, CONV_ID);
    expect(det.ok).toBe(true);
    if (det.ok) {
      expect(det.data.mensagens).toHaveLength(1);
    }

    const upd = await client.atualizarWhatsappConversa(ORG_ID, CONV_ID, {
      agentePausado: true,
      observacoesOperador: "Em atendimento",
    });
    expect(upd.ok).toBe(true);
    if (upd.ok) {
      expect(upd.data.agentePausado).toBe(true);
    }

    const rep = await client.responderWhatsappConversa(ORG_ID, CONV_ID, { texto: "Oi Carlos!" });
    expect(rep.ok).toBe(true);
    if (rep.ok) {
      expect(rep.data.conversa.totalMensagens).toBe(3);
    }

    expect(client.exportWhatsappConversaUrl(ORG_ID, CONV_ID, "md")).toBe(
      `/api/studio/api/admin/organizacoes/${ORG_ID}/whatsapp-conversas/${CONV_ID}/exportar?formato=md`,
    );
  });
});
