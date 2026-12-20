# ADR-0023: Autorização por Nível de Permissão nas rotas de escrita do Admin

- **Status:** Proposta (vira Aceita no merge; risco alto — permissões)
- **Data:** 2026-12-20
- **Autor:** Engenheiro Backend, IA e Dados
- **Issue Linear:** `SAA-99` (mãe `SAA-95`, fatia `SAA-95b`)
- **Relação com outros ADRs:** ADR-0007 (RBAC em 5 níveis, escopo por Unidade/Centro de Custo e Carteira), ADR-0017 (salvaguardas do Studio), ADR-0020 (Porteiro de Envio) e `SAA-95a` (operador obrigatório em `/api/*`, já na `main`).
- **Escopo desta fatia:** documenta a matriz completa das rotas de escrita de `/api/admin/*` e aplica `requireNivel(4)` só em `DELETE /organizacoes/:orgId`. As demais rotas seguem para `SAA-100`/`SAA-95c` e follow-ups, sem mudar comportamento neste PR.

## Decisão

1. **Regra única, sem cópia:** o middleware `requireNivel(n)` lê `operadorResolvido` do contexto (resolvido pelo middleware de `SAA-95a`) e chama `DynamicAgentManager.nivelDoOperador`, a mesma regra já usada pelo Studio: própria Organização interna (`nivelInterno`), Carteira do operador ou Nível 4 interno. Sem `organizationId`, avalia o nível interno (rotas de plataforma); com `organizationId` (ou função que o extrai da rota), avalia o nível efetivo naquela Organização. Em desenvolvimento sem login (`dev`), é isento como as demais regras do Admin. `NIVEL_INSUFICIENTE` responde 403.
2. **Auditoria de toda decisão:** com operador resolvido, grava `eventType: "admin.autorizacao_nivel"` na Organização do escopo (ou na interna, nas rotas de plataforma), com `userId` e payload `{ operadorId, operador, decisao: "permitido" | "negado", nivelExigido, nivelEfetivo, escopo, organizationId, metodo, rota, acao }`, antes de permitir ou lançar o 403.
3. **Legenda da matriz:** `I4` = Nível 4 interno (Master na Organização interna); `O2`/`O3`/`O4` = nível efetivo exigido na Organização cliente do caminho (se a Organização do caminho for a interna, vale `I4`); `C4` = nível efetivo 4 na camada do Studio (Organização do caminho ou Modelo Fazenda), regra já aplicada por `autorizarEscrita`/`autorizarAcaoStudio`. `…` = prefixo `/api/admin/organizacoes/:orgId`.

### Matriz rota × nível mínimo (`/api/admin/*`)

**`apps/mastra-server/src/admin/product-routes.ts` (40 rotas de escrita)**

| Rota | Nível |
| :--- | :--- |
| `POST /organizacoes`; `PUT /organizacoes/:orgId`; `DELETE /organizacoes/:orgId` (aplicado neste PR) | `I4` |
| `POST …/usuarios`; `PUT …/usuarios/:userId`; `DELETE …/usuarios/:userId` | `I4` |
| `POST …/usuarios/:userId/papeis`; `DELETE …/usuarios/:userId/papeis/:papelId` | `I4` |
| `POST …/papeis`; `PUT …/papeis/:papelId`; `DELETE …/papeis/:papelId` | `I4` |
| `POST …/carteiras`; `PUT …/carteiras/:carteiraId`; `DELETE …/carteiras/:carteiraId` | `I4` |
| `POST …/sessoes-waha`; `PUT …/sessoes-waha/:sessionName`; `DELETE …/sessoes-waha/:sessionName` | `I4` |
| `POST …/sessoes-waha/:sessionName/qr`; `POST …/pairing-code`; `POST …/desconectar`; `POST …/reiniciar`; `POST …/testar-envio` | `I4` |
| `PUT …/concessoes/:concessaoId`; `DELETE …/concessoes/:concessaoId`; `POST …/concessoes/:concessaoId/testar` | `I4` |
| `POST …/concessoes/:concessaoId/oauth/start`; `POST …/oauth/disconnect`; `POST /oauth/mcp/callback` | `I4` |
| `POST …/unidades`; `PUT …/unidades/:unidadeId` | `O3` |
| `DELETE …/unidades/:unidadeId` | `O4` |
| `POST …/grupos`; `PUT …/grupos/:grupoId` | `O2` |
| `DELETE …/grupos/:grupoId` | `O4` |
| `PATCH …/whatsapp-conversas/:conversaId`; `POST …/whatsapp-conversas/:conversaId/responder` | `O2` |
| `POST …/agendamentos`; `PUT …/agendamentos/:agendamentoId`; `POST …/agendamentos/:agendamentoId/executar` | `O2` |
| `DELETE …/agendamentos/:agendamentoId` | `O4` |

**`apps/mastra-server/src/admin/central-ia-routes.ts` (6 rotas)**

| Rota | Nível |
| :--- | :--- |
| `POST /ia/conexoes`; `PUT /ia/conexoes/:id`; `DELETE /ia/conexoes/:id`; `POST /ia/conexoes/:id/testar` | `I4` |
| `PUT /ia/funcoes/:funcao`; `POST /ia/funcoes/:funcao/testar` | `I4` |

**`apps/mastra-server/src/admin/whatsapp-routes.ts` (9 rotas)**

| Rota | Nível |
| :--- | :--- |
| `PUT /whatsapp/numero/perfil`; `POST /whatsapp/numero/registrar` | `I4` |
| `PUT /whatsapp/grupos/:wahaGroupId` | `I4` se `organizationId` é a interna; `O2` se cliente |
| `POST …/whatsapp/grupos/:grupoId/sincronizar`; `PATCH …/whatsapp/grupos/:grupoId`; `POST …/whatsapp/grupos/:grupoId/membros` | `O2` |
| `DELETE …/whatsapp/grupos/:grupoId` | `O4` |
| `POST …/whatsapp/kits` | `O2` |
| `POST …/usuarios/:usuarioId/remover-dos-grupos` | `O4` |

**`apps/mastra-server/src/app.ts` — rotas `admin.*` (16 rotas de escrita)**

| Rota | Nível |
| :--- | :--- |
| `POST …/agentes`; `PUT …/agentes/:agentId`; `POST …/agentes/:agentId/clonar`; `DELETE …/agentes/:agentId`; `POST …/agentes/:agentId/restaurar`; `POST …/agentes/:agentId/voltar-ao-padrao`; `POST …/agentes/:agentId/promover` | `C4` |
| `POST …/skills`; `PUT …/skills/:skillName`; `DELETE …/skills/:skillName` | `C4` |
| `POST …/concessoes` | `I4` |
| `POST …/telas-vermelhas/:id/decidir`; `POST …/agentes-dinamicos/:id/ativar` | `C4` |
| `POST …/arquiteto/propor`; `PUT …/pedidos-agente/:pedidoId`; `POST …/pedidos-agente/:pedidoId/avisar` | `C4` |

`POST …/agentes/:agentId/impacto` e `POST …/skills/:skillName/impacto` são prévias e não gravam; ficam fora da matriz de escrita. As rotas de leitura e as de `/api/chat/*` e webhooks públicos também ficam fora de `/api/admin/*`.

## Consequências e limites

- `DELETE /organizacoes/:orgId` passa a exigir Nível 4 interno, audita permitido/negado e mantém a trilha `organizacao.excluida` na interna; a validação de existência (404) continua no handler, depois da autorização.
- As demais rotas não mudam neste PR: a matriz é o contrato para `SAA-100` e follow-ups. Onde já há regra equivalente no código (Studio, Central de IA, WhatsApp), a matriz apenas a registra.
- **Unidade/Centro de Custo:** a exclusão de Organização tem como alvo a Organização inteira, sem Unidade ou Centro de Custo; `nivelDoOperador`/`resolverNivelEfetivo` continuam por Organização. O recorte por Unidade/Centro de Custo (`GLOSSARY.md:28`, ADR-0007) permanece pré-requisito explícito antes de qualquer rota que eleja esses escopos (follow-up do RBAC registrado no ADR-0020), sem alterar `resolverNivelEfetivo` nesta fatia.
- **Risco alto:** QA com banco/E2E rodados no SHA e Revisor com revisão de segurança explícita no PR; merge pelo Tech Lead.
