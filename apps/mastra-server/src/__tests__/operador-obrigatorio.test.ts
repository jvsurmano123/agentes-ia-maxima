import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { InMemoryChannelDriver, InMemoryMessageQueue } from "@maxima/channel-whatsapp";
import { InMemoryGovernanceStore } from "@maxima/governance-db";
import { ToolRegistry } from "@maxima/tool-registry";
import { createApp } from "../app.js";
import { createTestConfig } from "../config.js";
import { bootstrapOrganizations } from "../dev-seed.js";
import type { ModelResolver } from "../models/model-resolver.js";
import { createScriptedModel } from "../models/scripted-model.js";
import { createMaximaRuntime } from "../runtime.js";

const AUTH = { authorization: "Bearer test-admin-token" };
const AUTH_ID = "99999999-9999-4999-8999-999999999999";

function scriptedResolver(): ModelResolver {
  const executor = createScriptedModel({ modelId: "anthropic/claude-scripted", respond: () => ({ text: "ok" }) });
  const auditor = createScriptedModel({
    modelId: "google/gemini-scripted",
    respond: () => ({ text: '{"veredito":"APROVADO","divergencias":[],"parecer":"ok"}' }),
  });
  return {
    resolve: ({ role }) => (role === "auditor" ? auditor : executor).model,
    describe: ({ role }) =>
      role === "auditor"
        ? { modelId: "google/gemini-scripted", family: "google" }
        : { modelId: "anthropic/claude-scripted", family: "anthropic" },
  };
}

async function montar(env: "production" | "test") {
  const store = new InMemoryGovernanceStore({ vaultKey: randomBytes(32).toString("hex") });
  const config = createTestConfig({ env, cronTickMs: 0 });
  const runtime = await createMaximaRuntime({
    config,
    store,
    modelResolver: scriptedResolver(),
    toolRegistry: new ToolRegistry(),
    channel: { driver: new InMemoryChannelDriver({ sessions: config.waha.sessions }), queue: new InMemoryMessageQueue() },
    enableMemory: false,
    enableObservability: false,
  });
  await bootstrapOrganizations(runtime);
  const maxima = (await store.listAllOrganizacoes()).find((o) => o.tipo === "interna")!;
  return { runtime, store, app: createApp(runtime), maxima };
}

describe("x-operator-id obrigatório em produção", () => {
  it("Bearer válido sem operador em /api/chat/conversas e /api/admin/* recebe 401 e audita a recusa na Máxima", async () => {
    const h = await montar("production");
    try {
      const admin = await h.app.request(`/api/admin/organizacoes/${h.maxima.id}`, { headers: AUTH });
      expect(admin.status).toBe(401);
      expect(await admin.json()).toMatchObject({ error: "OPERADOR_OBRIGATORIO" });

      const chat = await h.app.request(`/api/chat/conversas?organizationId=${h.maxima.id}`, { headers: AUTH });
      expect(chat.status).toBe(401);
      expect(await chat.json()).toMatchObject({ error: "OPERADOR_OBRIGATORIO" });

      const recusas = await h.store.listAuditLogs(h.maxima.id, { eventType: "auth.operador_obrigatorio" });
      expect(recusas).toHaveLength(2);
      for (const recusa of recusas) {
        expect(recusa.userId).toBeNull();
        expect(Object.keys(recusa.payload).sort()).toEqual(["correlationId", "metodo", "rota"]);
        expect(recusa.payload.correlationId).toBe(recusa.correlationId);
      }
    } finally {
      await h.runtime.stop();
    }
  });

  it("GET /api/admin/auth/me segue sem operador; com o operador vinculado, /api/chat/conversas e /api/admin/* respondem 200", async () => {
    const h = await montar("production");
    try {
      const me = await h.app.request(`/api/admin/auth/me?authUserId=${AUTH_ID}&email=marcelo@maximaagro.com.br`, { headers: AUTH });
      expect(me.status).toBe(200);
      expect((await me.json()) as { vinculadoAgora: boolean }).toMatchObject({ vinculadoAgora: true });

      const operador = { ...AUTH, "x-operator-id": AUTH_ID };
      const admin = await h.app.request(`/api/admin/organizacoes/${h.maxima.id}`, { headers: operador });
      expect(admin.status).toBe(200);
      const chat = await h.app.request(`/api/chat/conversas?organizationId=${h.maxima.id}`, { headers: operador });
      expect(chat.status).toBe(200);
      expect(await chat.json()).toEqual({ conversas: [] });
    } finally {
      await h.runtime.stop();
    }
  });

  it("fora de produção, Bearer sem operador continua passando como antes", async () => {
    const h = await montar("test");
    try {
      const admin = await h.app.request(`/api/admin/organizacoes/${h.maxima.id}`, { headers: AUTH });
      expect(admin.status).toBe(200);
      const chat = await h.app.request(`/api/chat/conversas?organizationId=${h.maxima.id}`, { headers: AUTH });
      expect(chat.status).toBe(400);
      expect(await chat.json()).toMatchObject({ error: "ENTRADA_INVALIDA" });
      expect(await h.store.listAuditLogs(h.maxima.id, { eventType: "auth.operador_obrigatorio" })).toHaveLength(0);
    } finally {
      await h.runtime.stop();
    }
  });
});
