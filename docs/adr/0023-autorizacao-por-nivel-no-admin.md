# ADR-0023: Autorização por Nível de Permissão nas rotas de escrita do Admin

- **Status:** Proposta (vira Aceita no merge; risco alto — permissões)
- **Data:** 2026-12-20
- **Autor:** Engenheiro Backend, IA e Dados
- **Issue Linear:** `SAA-99` (mãe `SAA-95`, fatia `SAA-95b`)
- **Relação com outros ADRs:** ADR-0007 (RBAC em 5 níveis, escopo por Unidade/Centro de Custo e Carteira), ADR-0017 (salvaguardas do Studio), ADR-0020 (Porteiro de Envio) e `SAA-95a` (operador obrigatório em `/api/*`, já na `main`).
- **Escopo:** documenta a matriz completa das 73 rotas com verbo de escrita de `/api/admin/*` (71 que gravam + 2 prévias `POST .../impacto`, que não gravam), aplica `requireNivel(4)` só em `DELETE /organizacoes/:orgId` (`SAA-99`) e o recorte por Unidade/Centro de Custo na resolução de nível (`SAA-195`/`SAA-95b2`). As demais rotas seguem para `SAA-100`/`SAA-95c` e follow-ups, sem mudar comportamento neste PR.

## Decisão

1. **Regra única, sem cópia:** o middleware `requireNivel(n)` lê `operadorResolvido` do contexto (resolvido pelo middleware de `SAA-95a`) e chama `DynamicAgentManager.nivelDoOperador`, a mesma regra já usada pelo Studio: própria Organização interna (`nivelInterno`), Carteira do operador ou Nível 4 interno. Sem `organizationId`, avalia o nível interno (rotas de plataforma); com `organizationId` (ou função que o extrai da rota), avalia o nível efetivo naquela Organização. Em desenvolvimento sem login (`dev`), é isento como as demais regras do Admin (não audita). `NIVEL_INSUFICIENTE` responde 403.
2. **Auditoria de toda decisão com operador resolvido:** grava `eventType: "admin.autorizacao_nivel"` na Organização do escopo (ou na interna, nas rotas de plataforma), com `userId` e payload `{ operadorId, operador, decisao: "permitido" | "negado", nivelExigido, nivelEfetivo, escopo, organizationId, metodo, rota, acao }`, antes de permitir ou lançar o 403. O operador `dev` (sem login, fora de produção) é isento e não gera auditoria.
3. **Legenda da matriz:** `I4` = Nível 4 interno (Master na Organização interna); `O2`/`O3`/`O4` = nível efetivo exigido na Organização cliente do caminho (se a Organização do caminho for a interna, vale `I4`); `C4` = Nível 4 pela regra do Studio (`nivelDoOperador`: própria Organização interna com Papel Nível 4 irrestrito, Carteira ou Nível 4 interno irrestrito em qualquer camada; gravar `status: ativo` exige também `E4`); `E4` = Nível 4 efetivo na Organização do caminho pelo store (`resolverNivelEfetivo`: papel Nível 4 irrestrito na própria Organização ou Carteira Nível 4 vinda da interna; Nível 4 interno irrestrito sem Carteira não passa em Organização cliente). `…` = prefixo `/api/admin/organizacoes/:orgId`. **Vigente × alvo:** `I4` da Central de IA e do Número da Máxima, `C4` e `E4` registram regra já vigente; `SAA-100`/`SAA-95c` cobre 18 rotas: usuários e papéis (`I4`), concessões de edição/exclusão/teste/OAuth (`I4`), credenciais de IA `/ia/conexoes` (`I4`) e `DELETE` de sessão WAHA (`I4`); as demais linhas (`POST …/concessoes`, `/ia/funcoes`, `O2`/`O3`/`O4` de WhatsApp e as demais `O2`/`O3`/`O4` de `product-routes`) ficam para follow-ups, com `SAA-197` para `POST …/concessoes`, `/ia/funcoes` e WhatsApp `O2`/`O4`.
4. **Recorte por Unidade/Centro de Custo (`SAA-195`/`SAA-95b2`):** `unidadeIds: []` e `centroCustoIds: []` = irrestrito (Toda a Organização); lista não vazia = restrito às listadas (comparação case-insensitive). **Plataforma/Organização inteira** (sem `unidadeId` e sem `centroCustoId`, ex.: `DELETE /organizacoes/:orgId`): só contam Papéis irrestritos. **Com `escopo: { unidadeId?, centroCustoId? }`** (fail-closed): `unidadeId` exige `unidadeIds` vazio ou contendo o alvo e, sem `centroCustoId`, exige `centroCustoIds` vazio; `centroCustoId` exige `centroCustoIds` vazio ou contendo o alvo (com ambos, os dois casam); se nenhum Papel cobrir, o nível é 0. Carteira em Organização cliente mantém o nível da Carteira; em `nivelDoOperador` o fallback `nivelInterno === 4` só vale para Nível 4 interno irrestrito. `requireNivel` aceita `escopo` e audita `unidadeId`/`centroCustoId` no payload quando informados. Regra única em `papelCobreEscopo`/`maxNivelDosPapeis` (`rules.ts`), reutilizada por `resolverNivelEfetivoCom`, `nivelDoOperador` e `requireNivel`; `nivelMaximoDosPapeis` fica só para exibição/contexto de conversa.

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

Hoje `exigirGestao` libera Nível 4 interno ou qualquer Organização na Carteira do operador (CLC) sem checar nível, e `POST …/sincronizar` nem chama `exigirGestao`; portanto `O2`/`O4` acima são regra nova (mais restritiva), alvo do follow-up [`SAA-197`](https://linear.app/saasjvsurmano/issue/SAA-197), e não registro do comportamento atual.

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
- **Unidade/Centro de Custo (`SAA-195`/`SAA-95b2`):** a decisão formal do Tech Lead na `SAA-99` (21/12/2026 00:16 UTC) tirou o recorte da `SAA-99` e o colocou na fatia própria [`SAA-195`](https://linear.app/saasjvsurmano/issue/SAA-195), obrigatória e bloqueante antes de `SAA-100`/`SAA-95c`. Com a regra do item 4, o risco residual deixa de existir: Papel Nível 4 interno restrito a Unidade/Centro de Custo não passa como `I4` em rota de plataforma nem vira `I4` em Organização cliente. **Compatibilidade:** `dev-seed.ts` (`Diretor Executivo`, `Produtor / Gestor Geral`) e `scenario-fixtures.ts` (`Diretoria Executiva Máxima`, `Produtor Proprietário`, `Proprietário Santa Luzia`) passam a usar `unidadeIds: []` (Toda a Organização); aprovações de Tela Vermelha/B2B e publicar `ativo` de Organização inteira usam `resolverNivelEfetivo` sem escopo e exigem Papel Nível 4 irrestrito. Antes do deploy, conferir no banco a diretoria e os Papéis Nível 4 de cliente que precisam de autoridade em toda a Organização (aprovações B2B/Telas Vermelhas e publicação `ativo`) com `unidadeIds: []`.
- **Risco alto:** QA com banco/E2E rodados no SHA e Revisor com revisão de segurança explícita no PR; merge pelo Tech Lead.

## Checklist de seções
- [x] Contexto e problema: risco residual de Nível 4 restrito descrito no topo e no item 4.
- [x] Decisão: regra única de recorte por Unidade/Centro de Custo, auditoria e matriz rota × nível.
- [x] Alternativas consideradas: manter o risco residual ou antecipar o recorte; o TL optou por `SAA-195`.
- [x] Consequências e riscos: risco residual removido, compatibilidade da diretoria e dos N4 de cliente e limites do PR.
- [x] Dados/PII: não se aplica: sem novos dados pessoais; auditoria registra apenas IDs de Unidade/CC.
- [x] Acesso e permissões: regra fail-closed para alvo e só Papel irrestrito em plataforma/Organização.
- [x] Retenção e expurgo: não se aplica: nenhum novo dado persistido além da auditoria existente.
- [x] Rollback/reversão: não se aplica: reverter o PR restaura o comportamento anterior, sem migration.
- [x] Dependências e impacto: pré-requisito de `SAA-100`/`SAA-95c`; ADR-0007 e `SAA-95a` referenciados.
- [x] Plano de migração/adoção: sem migration; conferir `unidadeIds: []` da diretoria real antes do deploy.
