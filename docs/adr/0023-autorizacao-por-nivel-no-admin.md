# ADR-0023: Autorização por Nível de Permissão nas rotas de escrita do Admin

- **Status:** Proposta (vira Aceita no merge; risco alto — permissões)
- **Data:** 2026-12-20
- **Autor:** Engenheiro Backend, IA e Dados
- **Issue Linear:** `SAA-99` (mãe `SAA-95`, fatia `SAA-95b`); matriz inteira aplicada na `SAA-264`
- **Relação com outros ADRs:** ADR-0007 (RBAC em 5 níveis, escopo por Unidade/Centro de Custo e Carteira), ADR-0017 (salvaguardas do Studio), ADR-0020 (Porteiro de Envio) e `SAA-95a` (operador obrigatório em `/api/*`, já na `main`).
- **Escopo:** a matriz das 76 rotas com verbo de escrita de `/api/admin/*`: 74 com nível exigido e 2 prévias `POST .../impacto`, isentas porque não gravam. Começou com `DELETE /organizacoes/:orgId` (`SAA-99`) e o recorte por Unidade/Centro de Custo (`SAA-195`/`SAA-95b2`), seguiu com usuários, papéis, concessões, conexões de IA e sessões (`SAA-100`), Carteiras (`SAA-199`) e Rotinas (`SAA-237`), e a `SAA-264` aplicou as demais.

## Decisão

1. **Regra única, sem cópia:** o middleware `requireNivel(n)` lê `operadorResolvido` do contexto (resolvido pelo middleware de `SAA-95a`) e chama `DynamicAgentManager.nivelDoOperador`, a mesma regra já usada pelo Studio: própria Organização interna (`nivelInterno`), Carteira do operador ou Nível 4 interno. Sem `organizationId`, avalia o nível interno (rotas de plataforma); com `organizationId` (ou função que o extrai da rota), avalia o nível efetivo naquela Organização. Quando a Organização vem no corpo (`PUT /whatsapp/grupos/:wahaGroupId` e os grupos de `remover-dos-grupos`), `exigirNivel` aplica a mesma regra depois de validar o corpo e antes de ler o recurso ou chamar o provedor. Em desenvolvimento sem login (`dev`), é isento como as demais regras do Admin (não audita). `NIVEL_INSUFICIENTE` responde 403; Organização inexistente e recurso de outra Organização respondem 404, sem gravar.
2. **Auditoria de toda decisão com operador resolvido:** grava `eventType: "admin.autorizacao_nivel"` na Organização do escopo (ou na interna, nas rotas de plataforma e quando a Organização pedida não existe), com `userId` e payload `{ operadorId, operador, decisao: "permitido" | "negado", nivelExigido, nivelEfetivo, escopo, organizationId, metodo, rota, acao }`, antes de permitir ou lançar o 403. No Studio, a decisão de publicar `ativo` (`E4`) gera um segundo registro, sem `metodo` e `rota`. O operador `dev` (sem login, fora de produção) é isento e não gera auditoria.
3. **Legenda da matriz:** `I4` = Nível 4 interno (Master na Organização interna); `O2`/`O3`/`O4` = nível efetivo exigido na Organização do caminho (se ela for a interna, vale `I4`, menos nas conversas, item 5); `C4` = Nível 4 pela regra do Studio (`nivelDoOperador`: própria Organização interna com Papel Nível 4 irrestrito, Carteira ou Nível 4 interno irrestrito em qualquer camada; gravar `status: ativo` exige também `E4`); `E4` = Nível 4 efetivo na Organização do caminho pelo store (`resolverNivelEfetivo`: papel Nível 4 irrestrito na própria Organização ou Carteira Nível 4 vinda da interna; Nível 4 interno irrestrito sem Carteira não passa em Organização cliente). `…` = prefixo `/api/admin/organizacoes/:orgId`. **Toda a matriz está vigente:** nenhuma linha é alvo futuro. O teste `matriz-niveis-admin.test.ts` lê as rotas registradas no app, falha se uma rota de escrita não tiver nível declarado ou isenção com motivo, e exercita cada linha um degrau abaixo (403, nada gravado, provedor não chamado) e no nível exato.
4. **Recorte por Unidade/Centro de Custo (`SAA-195`/`SAA-95b2`):** `unidadeIds: []` e `centroCustoIds: []` = irrestrito (Toda a Organização); lista não vazia = restrito às listadas (comparação case-insensitive). **Plataforma/Organização inteira** (sem `unidadeId` e sem `centroCustoId`, ex.: `DELETE /organizacoes/:orgId`): só contam Papéis irrestritos. **Com `escopo: { unidadeId?, centroCustoId? }`** (fail-closed): `unidadeId` exige `unidadeIds` vazio ou contendo o alvo e, sem `centroCustoId`, exige `centroCustoIds` vazio; `centroCustoId` exige `centroCustoIds` vazio ou contendo o alvo (com ambos, os dois casam); se nenhum Papel cobrir, o nível é 0. Carteira em Organização cliente mantém o nível da Carteira; em `nivelDoOperador` o fallback `nivelInterno === 4` só vale para Nível 4 interno irrestrito. `requireNivel` aceita `escopo` e audita `unidadeId`/`centroCustoId` no payload quando informados. Regra única em `papelCobreEscopo`/`maxNivelDosPapeis` (`rules.ts`), reutilizada por `resolverNivelEfetivoCom`, `nivelDoOperador` e `requireNivel`; `nivelMaximoDosPapeis` fica para exibição, contexto de conversa e o atendimento de conversas da Máxima (item 5).
5. **Conversas de WhatsApp são `O2` também na interna:** ler, exportar, alterar (pausar o agente, observações) e responder é atendimento, feito pelo Consultor (Nível 2 interno) e pelo CLC (Carteira Nível 2 ou mais). Exigir `I4` nas conversas da Máxima tiraria o atendimento do Consultor. Na Máxima vale também o Papel recortado por Unidade (`regra: atendimento`): a conversa não tem Unidade, e o recorte não pode tirar o atendimento de quem já atende. Abaixo do Nível 2, ou sem a Organização na Carteira, não lê, altera nem responde. Listar e abrir auditam só a recusa, porque a página repete a consulta; exportar audita sempre.
6. **Decisão sem cache:** o operador (usuário, Organização, papéis e nível) e a Carteira são lidos do banco a cada requisição. Em produção há várias instâncias, e invalidar memória em uma não alcança as outras; por isso desativar, excluir, desvincular o login, mudar papel ou Carteira vale na requisição seguinte em todas.

### Matriz rota × nível mínimo (`/api/admin/*`)

**`apps/mastra-server/src/admin/product-routes.ts` e `rotinas-routes.ts` (43 rotas de escrita)**

| Rota | Nível |
| :--- | :--- |
| `POST /organizacoes`; `PUT /organizacoes/:orgId`; `DELETE /organizacoes/:orgId` | `I4` |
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
| `POST …/grupos`; `PUT …/grupos/:grupoId`; `DELETE …/grupos/:grupoId` | `O4` |
| `GET …/whatsapp-conversas`, `…/:conversaId` e `…/:conversaId/exportar`; `PATCH …/whatsapp-conversas/:conversaId`; `POST …/whatsapp-conversas/:conversaId/responder` | `O2` (também na interna) |
| `POST …/agendamentos`; `PUT …/agendamentos/:agendamentoId`; `PUT …/agendamentos/:agendamentoId/modo-envio`; `DELETE …/agendamentos/:agendamentoId`; `POST …/agendamentos/:agendamentoId/previa`; `POST …/agendamentos/:agendamentoId/simular`; `POST …/agendamentos/:agendamentoId/executar` | `O4` |

**`apps/mastra-server/src/admin/central-ia-routes.ts` (6 rotas)**

| Rota | Nível |
| :--- | :--- |
| `POST /ia/conexoes`; `PUT /ia/conexoes/:id`; `DELETE /ia/conexoes/:id`; `POST /ia/conexoes/:id/testar` | `I4` |
| `PUT /ia/funcoes/:funcao`; `POST /ia/funcoes/:funcao/testar` | `I4` |

**`apps/mastra-server/src/admin/whatsapp-routes.ts` (9 rotas)**

| Rota | Nível |
| :--- | :--- |
| `PUT /whatsapp/numero/perfil`; `POST /whatsapp/numero/registrar` | `I4` |
| `PUT /whatsapp/grupos/:wahaGroupId` | `I4` se `organizationId` do corpo é a interna; `O2` se cliente |
| `POST …/whatsapp/grupos/:grupoId/sincronizar`; `PATCH …/whatsapp/grupos/:grupoId`; `POST …/whatsapp/grupos/:grupoId/membros` | `O2` |
| `DELETE …/whatsapp/grupos/:grupoId` | `O4` |
| `POST …/whatsapp/kits` | `O2` |
| `POST …/usuarios/:usuarioId/remover-dos-grupos` | `O4` na Organização do caminho e na de cada grupo do corpo |

As leituras `GET …/whatsapp/grupos/:grupoId/convite` e `GET …/whatsapp/kit/sugestao` seguem a mesma regra `O2`, porque servem só a quem muda membros ou cria o kit. `GET …/whatsapp/kits/:kitId` também é `O2`, com auditoria, e está na matriz do teste: cada consulta faz o kit criar os próximos grupos.

**`apps/mastra-server/src/app.ts` — rotas `admin.*` (16 rotas de escrita)**

| Rota | Nível |
| :--- | :--- |
| `POST …/agentes`; `PUT …/agentes/:agentId`; `POST …/agentes/:agentId/clonar`; `DELETE …/agentes/:agentId`; `POST …/agentes/:agentId/restaurar`; `POST …/agentes/:agentId/voltar-ao-padrao`; `POST …/agentes/:agentId/promover` | `C4` (gravar `status: ativo` exige também `E4`) |
| `POST …/skills`; `PUT …/skills/:skillName`; `DELETE …/skills/:skillName` | `C4` (gravar `status: ativo` exige também `E4`) |
| `POST …/concessoes` | `I4` |
| `POST …/telas-vermelhas/:id/decidir`; `POST …/agentes-dinamicos/:id/ativar` | `E4` |
| `POST …/arquiteto/propor`; `PUT …/pedidos-agente/:pedidoId`; `POST …/pedidos-agente/:pedidoId/avisar` | `C4` |

`POST …/agentes/:agentId/impacto` e `POST …/skills/:skillName/impacto` são prévias e não gravam; são as duas isenções declaradas no teste e ficam fora da matriz de escrita. Os webhooks públicos e `/health` ficam fora de `/api/admin/*` e estão declarados com o motivo no mesmo teste.

**Leituras com telefone ou conversa de pessoas:** Nível 2 na Organização da rota, o mesmo de quem atende (usuários, grupos e membros, conversas, auditoria, rotinas, personas, Telas Vermelhas e pedidos). Só a recusa é auditada, porque a tela repete a consulta; exportar é sempre auditado. `grupos-disponiveis` pede `O4`. A visão geral do WhatsApp e a fila `GET /pedidos-agente` mostram só as Organizações que o operador pode ler. Leitura nova quebra o teste até ser declarada com ou sem nível, e as declaradas sem nível são testadas para não gravar nem mostrar telefone ou id de conversa a quem está abaixo desse Nível.

**Playground (`/api/chat/simulate` e `/stream`):** a conversa de teste usa dados reais, então exige Nível 2 e nunca menos que o da persona simulada, na Organização em que o turno roda. Persona da Máxima em uma fazenda exige o nível nas duas; número sem cadastro exige `I4`. A conferência se repete quando a Organização muda no meio da conversa. O que for gravado registra a origem e o operador. Nada sai pelo WhatsApp. `/api/chat/conversas*` exige Nível 2.

- **Papel recortado por Unidade:** vale na Máxima para ler as conversas de teste e para simular o atendimento (Nível 2), como nas conversas do WhatsApp. Persona de Nível 3 ou 4 e número sem cadastro continuam exigindo Papel irrestrito.
- **Memória:** é do operador, na Organização dos dados e na conversa. O id recebido no corpo não alcança a memória de outro operador, e trocar de Organização começa uma memória vazia. A memória do WhatsApp não muda.
- **Turno com erro ou interrompido:** guarda as Organizações que usou, e abrir a conversa exige Nível 2 em todas. Registro antigo com eventos e sem essa informação exige `I4`.
- **Tela Vermelha** aberta num teste traz `[Teste do Playground]` no resumo e `origem: "playground"` no payload.

**`GET /auth/me`** continua aberto a quem entrou: grava uma única vez o vínculo do login com a pessoa da equipe, com auditoria.

## Consequências e limites

- `DELETE /organizacoes/:orgId` passa a exigir Nível 4 interno, audita permitido/negado e mantém a trilha `organizacao.excluida` na interna; a validação de existência (404) continua no handler, depois da autorização.
- **Mais restritivo que antes da `SAA-264`:** o CLC com Carteira abaixo do Nível 4 deixa de criar, editar ou apagar grupos por `product-routes`, de tirar a configuração de um grupo e de remover pessoas dos grupos; com Carteira abaixo do Nível 2, deixa de configurar grupos e de responder conversas. Sessões de WhatsApp, Organizações e Concessões ficam só com o Nível 4 da Máxima. Antes de publicar, conferir em produção quem atende conversas e se tem Papel interno ou Carteira de Nível 2 ou mais.
- **Custo:** cada requisição autenticada relê o operador no banco (cerca de 5 consultas curtas por chave). É o preço de uma mudança de acesso valer na hora em todas as instâncias.
- **Unidade/Centro de Custo (`SAA-195`/`SAA-95b2`):** a decisão formal do Tech Lead na `SAA-99` (21/12/2026 00:16 UTC) tirou o recorte da `SAA-99` e o colocou na fatia própria [`SAA-195`](https://linear.app/saasjvsurmano/issue/SAA-195), obrigatória e bloqueante antes de `SAA-100`/`SAA-95c`. Com a regra do item 4, o risco residual deixa de existir: Papel Nível 4 interno restrito a Unidade/Centro de Custo não passa como `I4` em rota de plataforma nem vira `I4` em Organização cliente. **Compatibilidade:** `dev-seed.ts` (`Diretor Executivo`, `Produtor / Gestor Geral`) e `scenario-fixtures.ts` (`Diretoria Executiva Máxima`, `Produtor Proprietário`, `Proprietário Santa Luzia`) passam a usar `unidadeIds: []` (Toda a Organização); aprovações de Tela Vermelha/B2B e publicar `ativo` de Organização inteira usam `resolverNivelEfetivo` sem escopo e exigem Papel Nível 4 irrestrito. Antes do deploy, conferir no banco a diretoria e os Papéis Nível 4 de cliente que precisam de autoridade em toda a Organização (aprovações B2B/Telas Vermelhas e publicação `ativo`) com `unidadeIds: []`.
- **Risco alto:** QA com banco/E2E rodados no SHA e Revisor com revisão de segurança explícita no PR; merge pelo Tech Lead.

## Checklist de seções
- [x] Contexto e problema: risco residual de Nível 4 restrito descrito no topo e no item 4.
- [x] Decisão: regra única, auditoria de toda decisão, matriz rota × nível inteira, conversas `O2` e decisão sem cache.
- [x] Alternativas consideradas: manter o risco residual ou antecipar o recorte; o TL optou por `SAA-195`. Cache com invalidação em memória foi descartado por não alcançar as outras instâncias.
- [x] Consequências e riscos: risco residual removido, compatibilidade da diretoria e dos N4 de cliente, acessos que ficaram mais restritos e custo da leitura por requisição.
- [x] Dados/PII: não se aplica: sem novos dados pessoais; auditoria registra apenas IDs de Unidade/CC.
- [x] Acesso e permissões: regra fail-closed para alvo e só Papel irrestrito em plataforma/Organização.
- [x] Retenção e expurgo: não se aplica: nenhum novo dado persistido além da auditoria existente.
- [x] Rollback/reversão: não se aplica: reverter o PR restaura o comportamento anterior, sem migration.
- [x] Dependências e impacto: pré-requisito de `SAA-100`/`SAA-95c`; ADR-0007 e `SAA-95a` referenciados.
- [x] Plano de migração/adoção: sem migration; conferir antes do deploy `unidadeIds: []` da diretoria real e o nível de quem atende conversas.
