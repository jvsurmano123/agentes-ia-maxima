# ADR-0023: Autorização por Nível de Permissão nas rotas de escrita do Admin

- **Status:** Proposta (vira Aceita no merge; risco alto — permissões)
- **Data:** 2026-12-20
- **Autor:** Engenheiro Backend, IA e Dados
- **Issue Linear:** `SAA-99` (mãe `SAA-95`, fatia `SAA-95b`)
- **Relação com outros ADRs:** ADR-0007 (RBAC em 5 níveis, escopo por Unidade/Centro de Custo e Carteira), ADR-0017 (salvaguardas do Studio), ADR-0020 (Porteiro de Envio) e `SAA-95a` (operador obrigatório em `/api/*`, já na `main`).
- **Escopo desta fatia:** documenta a matriz completa das 73 rotas com verbo de escrita de `/api/admin/*` (71 que gravam + 2 prévias `POST .../impacto`, que não gravam) e aplica `requireNivel(4)` só em `DELETE /organizacoes/:orgId`. As demais rotas seguem para `SAA-100`/`SAA-95c` e follow-ups, sem mudar comportamento neste PR.

## Decisão

1. **Regra única, sem cópia:** o middleware `requireNivel(n)` lê `operadorResolvido` do contexto (resolvido pelo middleware de `SAA-95a`) e chama `DynamicAgentManager.nivelDoOperador`, a mesma regra já usada pelo Studio: própria Organização interna (`nivelInterno`), Carteira do operador ou Nível 4 interno. Sem `organizationId`, avalia o nível interno (rotas de plataforma); com `organizationId` (ou função que o extrai da rota), avalia o nível efetivo naquela Organização. Em desenvolvimento sem login (`dev`), é isento como as demais regras do Admin (não audita). `NIVEL_INSUFICIENTE` responde 403.
2. **Auditoria de toda decisão com operador resolvido:** grava `eventType: "admin.autorizacao_nivel"` na Organização do escopo (ou na interna, nas rotas de plataforma), com `userId` e payload `{ operadorId, operador, decisao: "permitido" | "negado", nivelExigido, nivelEfetivo, escopo, organizationId, metodo, rota, acao }`, antes de permitir ou lançar o 403. O operador `dev` (sem login, fora de produção) é isento e não gera auditoria.
3. **Legenda da matriz:** `I4` = Nível 4 interno (Master na Organização interna); `O2`/`O3`/`O4` = nível efetivo exigido na Organização cliente do caminho (se a Organização do caminho for a interna, vale `I4`); `C4` = Nível 4 pela regra do Studio (`nivelDoOperador`: própria Organização interna, Carteira ou Nível 4 interno em qualquer camada; gravar `status: ativo` exige também `E4`); `E4` = Nível 4 efetivo na Organização do caminho pelo store (`resolverNivelEfetivo`: papel Nível 4 na própria Organização ou Carteira Nível 4 vinda da interna; Nível 4 interno sem Carteira não passa em Organização cliente). `…` = prefixo `/api/admin/organizacoes/:orgId`. **Vigente × alvo:** `I4` da Central de IA e do Número da Máxima, `C4` e `E4` registram regra já vigente; as demais linhas (`I4` de `product-routes`, `POST …/concessoes`, `O2`/`O3`/`O4`) são o alvo contratado para `SAA-100`/`SAA-95c`.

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
| `POST …/sessoes-waha/:sessionName/qr`; `POST …/sessoes-waha/:sessionName/pairing-code`; `POST …/sessoes-waha/:sessionName/desconectar`; `POST …/sessoes-waha/:sessionName/reiniciar`; `POST …/sessoes-waha/:sessionName/testar-envio` | `I4` |
| `PUT …/concessoes/:concessaoId`; `DELETE …/concessoes/:concessaoId`; `POST …/concessoes/:concessaoId/testar` | `I4` |
| `POST …/concessoes/:concessaoId/oauth/start`; `POST …/concessoes/:concessaoId/oauth/disconnect`; `POST /oauth/mcp/callback` | `I4` |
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
| `POST /ia/conexoes`; `PUT /ia/conexoes/:id`; `DELETE /ia/conexoes/:id`; `POST /ia/conexoes/:id/testar` | `I4` (vigente) |
| `PUT /ia/funcoes/:funcao`; `POST /ia/funcoes/:funcao/testar` | `I4` (vigente) |

**`apps/mastra-server/src/admin/whatsapp-routes.ts` (9 rotas)**

| Rota | Nível |
| :--- | :--- |
| `PUT /whatsapp/numero/perfil`; `POST /whatsapp/numero/registrar` | `I4` (vigente: `exigirGestaoDoNumero`) |
| `PUT /whatsapp/grupos/:wahaGroupId` | `I4` se `organizationId` do corpo é a interna; `O2` se cliente (alvo) |
| `POST …/whatsapp/grupos/:grupoId/sincronizar`; `PATCH …/whatsapp/grupos/:grupoId`; `POST …/whatsapp/grupos/:grupoId/membros` | `O2` (alvo) |
| `DELETE …/whatsapp/grupos/:grupoId` | `O4` (alvo) |
| `POST …/whatsapp/kits` | `O2` (alvo) |
| `POST …/usuarios/:usuarioId/remover-dos-grupos` | `O4` (alvo) |

Hoje `exigirGestao` libera Nível 4 interno ou qualquer Organização na Carteira do operador (CLC) sem checar nível, e `POST …/sincronizar` nem chama `exigirGestao`; portanto `O2`/`O4` acima são regra nova (mais restritiva), alvo do `SAA-95c`, e não registro do comportamento atual.

**`apps/mastra-server/src/app.ts` — rotas `admin.*` (16 rotas de escrita)**

| Rota | Nível |
| :--- | :--- |
| `POST …/agentes`; `PUT …/agentes/:agentId`; `POST …/agentes/:agentId/clonar`; `DELETE …/agentes/:agentId`; `POST …/agentes/:agentId/restaurar`; `POST …/agentes/:agentId/voltar-ao-padrao`; `POST …/agentes/:agentId/promover` | `C4` (vigente; gravar `status: ativo` exige também `E4`) |
| `POST …/skills`; `PUT …/skills/:skillName`; `DELETE …/skills/:skillName` | `C4` (vigente; gravar `status: ativo` exige também `E4`) |
| `POST …/concessoes` | `I4` (alvo) |
| `POST …/telas-vermelhas/:id/decidir`; `POST …/agentes-dinamicos/:id/ativar` | `E4` (vigente: `resolverNivelEfetivo` do store) |
| `POST …/arquiteto/propor`; `PUT …/pedidos-agente/:pedidoId`; `POST …/pedidos-agente/:pedidoId/avisar` | `C4` (vigente) |

`POST …/agentes/:agentId/impacto` e `POST …/skills/:skillName/impacto` são prévias e não gravam; ficam fora da matriz de escrita. As rotas de leitura e as de `/api/chat/*` e webhooks públicos também ficam fora de `/api/admin/*`.

## Consequências e limites

- `DELETE /organizacoes/:orgId` passa a exigir Nível 4 interno, audita permitido/negado e mantém a trilha `organizacao.excluida` na interna; a validação de existência (404) continua no handler, depois da autorização.
- As demais rotas não mudam neste PR: a matriz é o contrato para `SAA-100` e follow-ups. As linhas vigentes registram a regra atual (Central de IA e Número da Máxima `I4`; Studio `C4`/`E4`); as linhas de `product-routes`, `POST …/concessoes` e `O2`/`O3`/`O4` (inclusive WhatsApp, onde `O2`/`O4` são mais restritivos que `exigirGestao` hoje) são alvo a implementar, não comportamento atual.
- **Unidade/Centro de Custo (decisão formal do Tech Lead na `SAA-99`, 21/12/2026 00:16 UTC):** o recorte por Unidade/Centro de Custo **não** entra nesta fatia; `SAA-99` opera por Organização (nível interno em rota de plataforma; nível efetivo por Organização nas demais). `DELETE /organizacoes/:orgId` é ação de plataforma sobre a Organização inteira, sem Unidade/Centro de Custo como alvo. O recorte vira a fatia própria [`SAA-195`](https://linear.app/saasjvsurmano/issue/SAA-195) (`SAA-95b2`, risco alto), obrigatória e bloqueante antes de `SAA-100`/`SAA-95c` aplicar `requireNivel` em outras rotas e antes de qualquer rota que eleja Unidade/Centro de Custo. **Risco residual declarado até `SAA-195`:** operador interno com Papel Nível 4 restrito a uma Unidade/Centro de Custo hoje passa como `I4` em rota de plataforma (`maxNivelDosPapeis` ignora `unidadeIds`/`centroCustoIds`; `nivelDoOperador` dá Nível 4 interno global); o Tech Lead aceita o risco de forma explícita e registrada na issue até a fatia `SAA-195`.
- **Risco alto:** QA com banco/E2E rodados no SHA e Revisor com revisão de segurança explícita no PR; merge pelo Tech Lead.
