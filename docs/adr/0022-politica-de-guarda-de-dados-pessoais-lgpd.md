# ADR-0022: Política de guarda de dados pessoais (LGPD)

- **Status:** Proposta (desenho antecipado a pedido do Boss; **SAA-162 reaberta só para este desenho** e **construção de SAA-163..165 adiada pelo dono em D14**, ver §8. A recomendação do Tech Lead é retomar antes do 1º cliente externo.)
- **Data:** 2026-12-20
- **Autor:** Tech Lead Máxima
- **Issue Linear:** `SAA-162` (mãe `SAA-111`, cancelada por D14)
- **Spec de referência:** `max-prd-02-whatsapp-100-e-melhorias.md` §5.10 (e §5.6 / `SAA-145` para GPS)
- **Decisões do dono:** documento `2026-12-20-max-100-whatsapp-admin-interno.md` (D1, D2, D5, D14)
- **Levantamentos de apoio:** `max-saa-165-146-levantamento-retencao-observabilidade.md` (20/12/2026) e `max-saa-131-confirmacao-e-pendencias.md` (20/12/2026)
- **Relação com outros ADRs:** já na `main`: ADR-0002, ADR-0008, ADR-0011, ADR-0015, ADR-0018 e ADR-0009/0013/0014 (conexões de LLM e multimodal). **Propostos em PRs abertos, ainda não vigentes:** ADR-0019 (#23, Pedido de Liberação), ADR-0020 (#24, Porteiro de Envio) e ADR-0021 (#25, Contrato de capacidade por Organização). Este ADR **depende do merge prévio de #23 e #24**; o #25 não é pré-requisito (o §6 do ADR-0021 só descreve o cofre já existente, `encrypted_secret`/`vault.ts`, sem regra nova de credencial). Enquanto #23 e #24 não entrarem na `main`, as referências a esses ADRs, a `envios_porteiro` e aos campos futuros de `telas_vermelhas` são propostas, não regras vigentes.
- **Natureza:** política de produto e engenharia, não parecer jurídico. O jurídico do dono confirma bases legais, prazos e contratos antes do 1º cliente externo.

## Contexto

O Max roda 24/7 no WhatsApp e o Admin é só da equipe Máxima (D1 e D2). Para conversar, decidir travas e prestar contas, ele guarda dados de pessoas da Organização cliente (donos, gerentes, vaqueiros, consultores): nome, telefone, papel e nível, organograma, mensagens e transcrições de áudio, fotos, pedidos de liberação com valor e justificativa, auditoria e credenciais de integrações.

O dono adiou a LGPD em 20/12/2026 (D14): `SAA-111` e a construção de `SAA-163` a `SAA-165` ficaram fora do plano; `SAA-162` está reaberta só para este desenho, sem autorizar construção nem exclusão. O mínimo já é regra e continua valendo: credencial só no cofre, Admin só da equipe Máxima, sem dado pessoal em log, chat ou tabela compartilhada. Esse mínimo ainda não está 100% implementado: o Admin mostra telefone cru (`apps/admin-web/src/components/whatsapp/ConversasWhatsappView.tsx:788-791,993-995`), a auditoria da resposta manual grava `chatId` tanto no sucesso quanto no ramo de falha (`apps/mastra-server/src/admin/product-routes.ts:957-967` e `:986-991`) e as rotas do Admin por Organização ainda não validam Carteira/Nível por rota (§4). Este ADR deixa o desenho pronto para quando o dono mandar construir, sem autorizar nenhuma exclusão automática agora.

O que existe hoje (`origin/main` `eb9f8cc`; inventário completo no levantamento `SAA-165/146`):

| Dado | Onde fica hoje | Guarda hoje | Lacuna |
| :--- | :--- | :--- | :--- |
| Usuários e vínculos | `usuarios`, `usuario_papeis`, `carteiras` (`packages/governance-db/src/schema.ts:115-218`) | Sem prazo; excluir usuário é hard delete e não limpa referências (`apps/mastra-server/src/admin/product-routes.ts:364-369`) | Referências em conversas, pedidos e auditoria ficam |
| Ficha e organograma (até 150 pessoas) | `organizacoes.parametros_metodologia` (`schema.ts:77-80`; `packages/shared-types/src/metodologia.ts:103-140`) | Sobrescrito no lugar; sai só com a Organização | Nome, cargo e telefone completos no Admin e nas leituras |
| Conversas e mensagens | `whatsapp_conversas` e `whatsapp_mensagens` (`schema.ts:915-1008`; gravadas em `runtime.ts:990-1015,1151-1174`) | Sem TTL nem expurgo; Admin exporta telefone e texto completos (`product-routes.ts:996-1079`) | Texto, transcrição, legenda, `raio_x`, `eventos`, `ultima_mensagem_preview` (`schema.ts:935`), `observacoes_operador` (`schema.ts:939`), `chat_id`/`titulo`/`contato_nome`/`contato_telefone` de `whatsapp_conversas`, `remetente_nome`/`remetente_telefone`/`erro_entrega` de `whatsapp_mensagens` e telefone sem prazo |
| Participantes dos grupos | `whatsapp_participantes` (`schema.ts:332-356`; `0011_numero_maxima_grupos.sql:61-81`; exibido no Admin em `apps/admin-web/src/components/whatsapp/GrupoDetalhePainel.tsx:238,428-436`) | Sem prazo nem expurgo; o levantamento `SAA-165/146:31` já aponta "sem expurgo automático" | `participante` (JID/LID), `telefone`, `nome` e `papel` de quem está nos Grupos de Área (ADR-0015) |
| Sessões do WhatsApp | `sessoes_waha` (`schema.ts:223-260`) | Sem prazo nem expurgo | `phone_number`, `push_name`, `lid` e `last_error` (até 500 caracteres, pode conter telefone/JID) |
| Kits de grupos | `whatsapp_kits` (`schema.ts:360-396`; `packages/shared-types/src/whatsapp-grupos.ts:307-318`) | Sem prazo nem expurgo | `administradores`, `itens` (`membros`, `naoAdicionados`, `nome`, `conviteUrl`) e `solicitado_por`: nomes, telefones e links de entrada |
| Memória, traces e workflows | Schema `mastra` (`apps/mastra-server/src/memory/memory.ts:136-190`; `runtime.ts:412-428`; Observability com `MastraStorageExporter` em `runtime.ts:701-711`) | Mastra sem TTL e sem RLS de tenant; `organization_id` só foi conferido em `memory.ts:77-78`; `SensitiveDataFilter` não configurado | Spans/traces, snapshots de workflow e memória podem duplicar conversa e contexto |
| Fila | `pg-boss` (`packages/channel-whatsapp/src/queue.ts:71-73,95-113`) | Não usada em produção na Vercel (fila direta em memória + `waitUntil`, `runtime.ts:525-527`); se rodar em servidor persistente, payload por 7 a 14 dias | Fora do RLS de governança |
| Dedup inbound | `whatsapp_inbound_dedup` (`schema.ts:262-276`) | Expurgo probabilístico de 7 dias (`repository.ts:5594-5609`) | ADR-0019 (PR #23) propõe ≥ 30 dias e frescor |
| Mensagens de grupo | `grupos_whatsapp` e `whatsapp_mensagens` | **Hoje sem retenção definida** (`docs/adr/0015-numero-da-maxima-e-grupos-de-area.md:49` só registra que "a retenção ainda não foi definida"); este ADR propõe 90 dias no §2 | Proposta de prazo está no §2; apagar texto e manter metadados do grupo |
| Mídia | Bytes processados em memória (`packages/channel-whatsapp/src/media.ts:156-254`); persiste só o resumo em `whatsapp_mensagens.midia` (`runtime.ts:971-980,994-1015`); `texto_transcrito` na mensagem | Sem prazo; não há bucket do Supabase Storage para mídia do Max; banco da Evolution com 0 `Message`/`Chat`/`Contact`/`Media` hoje | Sem prazo para resumo e transcrição; anexos podem ir ao modelo multimodal |
| GPS e localização | Não coletado hoje como campo estruturado; coordenadas podem aparecer em texto livre de evidência (`apps/mastra-server/src/metodologia/plano-acao.ts:156`, `metodologia/tools.ts:188`) e em metadados de mídia processados em memória (`packages/tool-registry/src/adapters/ingestion.ts:792-800`) | Sem prazo nem regra explícita | `SAA-145` diz que GPS segue LGPD; falta prazo e regra de uso |
| PDF "Detalhes do pedido" | Gerado sob demanda (`SAA-76`/`SAA-130`) | Só o tempo do envio | Não guardar cópia; URL de mídia curta |
| Pedidos de liberação | `telas_vermelhas` (`schema.ts:575-623`; `three-layer-audit.ts:547-564` guarda `executorText`, `toolLog`, `parecer_auditor`, `resumo`, `acao_irreversivel`, `payload_executor`/`hitlRequests` e `aprovacoes[].justificativa`) | Imutável por trigger, sem prazo | Texto livre e anexos para sempre; campos `codigo`/valor/decisão/hash são proposta do ADR-0019 (#23) |
| Pedidos de agente | `solicitacoes_agente` (`schema.ts:660-704`) | Sem prazo; `descricao` livre até 2000 caracteres e `motivo` livre até 1000 caracteres | `solicitante_nome`, `solicitante_telefone`, `chat_id`, `session_id`, `descricao` e `motivo` sem prazo nem máscara (`schema.ts:667-672`) |
| Auditoria | `audit_logs` (`schema.ts:709-728`) | Append-only (`0001_initial_governance_rls.sql:347-363`); sobrevive à exclusão da Organização (`0005:18-19`) | Guarda telefone/chatId e `originalText` completo (`runtime.ts:1566-1572`), inclusive `chatId` na resposta manual do Admin (`product-routes.ts:957-967,986-991`) |
| Credenciais | `concessoes_ferramenta.encrypted_secret` e `provedores_llm.encrypted_api_key` (`schema.ts:420-421,436-439,746-753`) | Cifradas AES-256-GCM (`packages/governance-db/src/vault.ts:1-18`), só escrita | Sem política de rotação |
| Logs técnicos | Logger do servidor, logs da Vercel (Hobby: 1 h, sem drain) e Docker (10 MB × 3 por container) | `redactSecrets` só cobre segredo/URL (`apps/mastra-server/src/env.ts:51-56`) | Pode conter JID/telefone/chatId (`runtime.ts:1017-1020,1123,1175-1179,2350`); `mastra/index.ts:59` loga o objeto de erro de `resolveRequestContext` (telefone fixo em `:55`): higiene de log; sem máscara de CPF |
| Backups | Postgres do app no Supabase (plano não verificado); Postgres da Evolution só em volume Docker local | Sem rotina própria no repo/VPS; depende do plano do Supabase (Free sem backup; Pro 7 dias; Team 14; Enterprise 30; PITR à parte) | Retenção e cópias não confirmadas; mudar backup exige OK do dono |
| Métricas do turno (SAA-146) | Proposta `whatsapp_metricas_turno` (só números, modelo e IDs de conversa/mensagem) | Ainda não existe | Retenção definida neste ADR (§2) |

**Quem acessa hoje:** runtime `maxima_app` com RLS forçada por Organização (`repository.ts:5326-5356`); equipe Vercel (1 OWNER, que enxerga segredos dos projetos), administradores do projeto Supabase, root/Docker da VPS (veem volumes, logs e ambiente da Evolution) e operadores internos no Admin. O operador interno é obrigatório desde `SAA-95a`, mas as rotas por Organização do Admin só chamam `requireOrg(orgId)` (`product-routes.ts:236-243`, usado em `:340, :439, :899, :999, :1085, :1195`; e `app.ts:647-656` lê telas-vermelhas sem conferir Carteira/Nível), que só confere se a Organização existe; o filtro por Carteira/Nível é apenas na UI (`apps/admin-web/src/components/Providers.tsx:85-87`), e o middleware `app.ts:397-419` só exige operador interno ativo. Qualquer operador interno ativo consegue ler, responder ou exportar conversas de outra Organização se souber o ID, e o mesmo vale para as demais rotas por Organização do Admin (usuários, grupos, concessões, agendamentos etc.).

Máscaras existentes: `mascararTelefone` (`apps/mastra-server/src/metodologia/tools.ts:104-106`) só é usada na auditoria da Ficha (`:296`); não existe máscara de CPF; chaves de API já são mascaradas (`repository.ts:2209`).

## Decisão

### 1. Escopo e princípios

1. **Minimização:** guardar só o necessário para governança, contexto da conversa e prestação de contas. Dado de negócio lido de ERP, planilha ou MCP **não é copiado** para o nosso banco (ADR-0008); fica só a origem e a data (ADR-0018).
2. **Finalidade:** contexto da conversa e operação do Admin (`SAA-147`), prova de quem decidiu (ADR-0019, proposto #23), auditoria e segurança. Nada é usado para crédito, RH, publicidade de terceiro ou decisão automatizada sobre pessoas.
3. **Dados sensíveis e CPF:** nunca pedir nem usar em campo estruturado saúde, biometria, religião, política, orientação sexual ou vida pessoal. Se um dado sensível chegar em texto livre de conversa ou evidência, não é usado para decidir nem devolvido em resumo; deve ser redigido/expurgado quando detectado (SAA-163) ou sair no prazo mínimo da categoria (§2), sem virar campo do cadastro. CPF só quando indispensável para nota, boleto ou cadastro fiscal, e **sempre mascarado** em log, auditoria, evento e Admin (regra única no §3). No Pedido de Liberação, nunca conta bancária, chave Pix, CPF ou senha (ADR-0019 §9, proposto #23).
4. **100% WhatsApp para o titular:** o cliente não tem login. O titular pede pelo Max ou pela Organização, e a equipe Máxima atende pelo Admin (§6). Nenhuma tela ou link para cliente (D1).
5. **Responsabilidade:** a Organização cliente responde pelos dados dos seus usuários; o Max atua como operador e a Máxima responde pelos dados dos seus próprios operadores. O contrato de operador e a indicação do encarregado (DPO) ficam para o jurídico do dono antes do 1º cliente externo.
6. **Base legal (proposta, a confirmar pelo jurídico):** execução de contrato para operar o Max; exercício regular de direitos para auditoria e prevenção a fraude; consentimento apenas para publicação e marketing (quando houver); obrigação legal para documentos fiscais e financeiros.
7. **Direitos do titular:** acesso, correção de dados cadastrais, confirmação de tratamento e eliminação, pelo fluxo do §6 (LGPD art. 18, I, II, III e VI).

### 2. Prazos de guarda (proposta; **decisão final é do dono**)

| Categoria | O que guarda | Prazo padrão proposto | Ao vencer |
| :--- | :--- | :--- | :--- |
| Conversa, transcrição, memória e traces | Texto em `whatsapp_mensagens` (inclusive `texto_transcrito`, `remetente_nome`, `remetente_telefone`, `erro_entrega`), `whatsapp_conversas` (`chat_id`, `titulo`, `contato_nome`, `contato_telefone`, `ultima_mensagem_preview`, `observacoes_operador`), `raio_x` e `eventos`, mais threads, spans/traces, snapshots de workflow e working memory do schema `mastra` | **90 dias** para texto completo; resumo sem dado pessoal pode ficar até 12 meses | Apagar texto, transcrição, legenda, título, `chat_id`, `contato_nome`, `contato_telefone`, `remetente_nome`, `remetente_telefone`, `erro_entrega`, `raio_x`, `eventos`, preview, observações e o equivalente no `mastra` (threads, spans/traces, snapshots e working memory); manter contagem e datas |
| Mídia não confirmada | Resumo em `whatsapp_mensagens.midia` (`kind`, `mimeType`, `filename`, `caption`, `summary`) e `texto_transcrito`; áudio/foto/documento sem confirmação (`SAA-131`) | **24 h** (proposta da `SAA-131`, ainda **a confirmar**; não é regra fechada e é o prazo máximo do resumo já gravado, não autorização para gravar antes do "1": nada é gravado sem confirmação, `SAA-131:13,18`) | Descartar; hoje os bytes já são processados em memória (`packages/channel-whatsapp/src/media.ts:156-254`) |
| Evidência confirmada | Foto, documento, áudio ou GPS confirmado como prova de visita ou pedido | **12 meses** ou enquanto durar o plano/pedido, o que for maior | Descartar e guardar só a referência |
| GPS e localização | Hoje não há campo estruturado no app; coordenadas podem aparecer em texto livre de evidência (`plano-acao.ts:156`; `metodologia/tools.ts:188`) e em metadados de mídia processados em memória (`ingestion.ts:792-800`). Se coletado no futuro, tratar como dado pessoal (`SAA-145`) | **12 meses** junto com a evidência, ou **24 h** se não confirmada; não criar campo estruturado sem decisão do dono | Expurgar junto com a evidência/texto; manter só a referência sem coordenada |
| Ficha e organograma | Nomes, cargos, telefones de pessoas da Organização | Enquanto a Organização estiver ativa | 30 dias após o encerramento, excluir ou anonimizar |
| Usuários | Nome, telefone, e-mail, papéis | Enquanto ativos | Desativado: remover nome, telefone e e-mail em 30 dias; auditoria mantém `usuarioId` pseudonimizado |
| Pedido de liberação | Pedido, valor, responsáveis, aprovações e justificativa em `telas_vermelhas` (inclusive `resumo`, `acao_irreversivel`, `payload_executor`/`hitlRequests`, `aprovacoes[].justificativa`, `executorText`, `toolLog` e `parecer_auditor`) | **5 anos** se envolve dinheiro (pagamento, compra, boleto, proposta); **12 meses** nos demais | Sanitizar texto livre, `resumo`, `acao_irreversivel`, `payload_executor.hitlRequests`, `aprovacoes[].justificativa`, `executorText`, `toolLog`, `parecer_auditor` e anexos (com OK do dono e caminho privilegiado, pois a linha é imutável por trigger); manter `codigo`, valor, decisão, hash e IDs (campos propostos pelo ADR-0019/PR #23) |
| Auditoria | Eventos e decisões em `audit_logs` | **5 anos** (salvo obrigação maior) | Arquivar ou anonimizar; nunca guardar telefone completo nem texto livre; a tabela é append-only e exige caminho privilegiado de anonimização (SAA-164) |
| Pedidos de agente | `solicitacoes_agente`: `descricao`, `motivo`, `solicitante_nome`, `solicitante_telefone`, `chat_id`, `session_id` | **90 dias** após resolvidos | Apagar descrição, `motivo` e PII (nome, telefone, `chat_id`, `session_id`); manter status, datas e id pseudonimizado |
| Envios do Porteiro | `envios_porteiro` (ADR-0020, **proposto no PR #24**) | Metadados **12 meses** (proposta nova deste ADR; o ADR-0020 decide que o `conteudo` some ao enviar, bloquear ou expirar o adiado em 7 dias, e nunca existe em `registrar`) | O `conteudo` some ao enviar, bloquear ou expirar em 7 dias (ADR-0020 §5/§9); metadados expiram em 12 meses |
| Dedup inbound | `whatsapp_inbound_dedup` | **30 dias** (ADR-0019, proposto #23; hoje o expurgo é de 7 dias) | Expurgo automático |
| Playground | `playground_conversas` e turnos | **30 dias** ou quando o operador apagar | Cascata simples; só com dado fictício |
| Métricas do turno (SAA-146) | `whatsapp_metricas_turno` (proposta): tokens, custo, latência, nota do auditor, modelo e IDs de conversa/mensagem; sem conteúdo | **12 meses**; ao expurgar a conversa, apagar ou anonimizar os IDs e manter só o agregado diário por Organização | Expurgo próprio, sem tocar em conteúdo |
| Credenciais | `encrypted_secret`, chaves de LLM | Enquanto a Concessão ou a Conexão de LLM estiver ativa | Revogar e apagar na remoção; rotação periódica a definir |
| Logs técnicos | Logger do servidor, Vercel e Docker | **Meta proposta: 30 dias.** Hoje a Vercel Hobby guarda 1 h de runtime log e não há log drain; Docker gira ~30 MB por container | Exige decisão e custo (plano Vercel/Observability Plus ou log drain); sem telefone, CPF, texto ou segredo desde a origem (`SAA-163`) |
| Backups | Cópia do banco do app (Supabase), Postgres da Evolution e snapshots da VPS | **Meta proposta: 30 dias.** Hoje o backup do Supabase depende do plano (não verificado; Free sem backup, Pro 7 dias, Team 14, Enterprise 30, PITR à parte) e o Postgres da Evolution está só em volume Docker local, sem rotina | Confirmar plano e definir retenção; o expurgo age no banco vivo e o dado sai das cópias ao fim do prazo de backup definido |
| Participantes de grupos | `whatsapp_participantes`: `participante` (JID/LID), `telefone`, `nome` e `papel` (ADR-0015) | Enquanto o grupo estiver ativo; **30 dias** após o grupo ser removido ou a sessão ser encerrada | Apagar ou anonimizar JID/LID, telefone e nome; manter só id pseudonimizado e papel para contagem, se necessário |
| Sessões do WhatsApp | `sessoes_waha`: `phone_number`, `push_name`, `lid` e `last_error` | Enquanto a sessão estiver ativa; **30 dias** após o encerramento ou a desconexão | Apagar ou anonimizar `phone_number`, `push_name`, `lid` e `last_error` |
| Kits de grupos | `whatsapp_kits`: `administradores`, `itens` (`membros`, `naoAdicionados`, `nome`, `conviteUrl`) e `solicitado_por` | Enquanto o kit estiver em andamento; **30 dias** após a conclusão ou falha | Apagar ou anonimizar nomes, telefones, `membros`, `naoAdicionados`, `administradores`, `solicitado_por` e `conviteUrl`; manter status, contagens e datas |

- **Regra geral para texto livre e JSON:** todo campo de texto livre ou JSON que carregue PII (inclusive campos novos, `motivo`, `resumo`, `acao_irreversivel`, `hitlRequests`, `justificativa`, `last_error` e `erro_entrega`) segue o prazo e o expurgo da categoria da linha; a lista testável da `SAA-164b`/`SAA-165a` cobre tabela por tabela, sem depender de enumerar só as colunas citadas aqui.
- Os prazos são configuráveis por Organização só no que a lei permitir; prazo menor vale sempre que o titular pedir (§6).
- **Nada é apagado sem job com trava e relatório.** O primeiro job (`SAA-165`) só lista o que apagaria; ligar a exclusão real e qualquer migration destrutiva exige OK do dono (manual vigente).

### 3. O que é mascarado (base da `SAA-163`)

- **Função única de máscara** para telefone e CPF, usada no logger, na auditoria, nos eventos e nas respostas do Admin. Proposta de formato: telefone mantém DDI e últimos 4 dígitos (`+55 ** *****-1234`); CPF mostra no máximo 3 dígitos (`***.***.123-**`) ou a máscara que o jurídico preferir.
- **Regra única, por padrão:** telefone e CPF nunca aparecem completos em log, evento de auditoria, Radar do que falta, mensagem de exceção, PDF de detalhes, lista ou exportação em lote do Admin.
  - **Telefone:** o Admin pode revelar completo **somente** numa ação explícita de operador interno autenticado, uma pessoa por vez, com motivo obrigatório e registro auditado da revelação.
  - **CPF:** nunca completo dentro do Max (Admin, log, auditoria, evento ou PDF); no máximo 3 dígitos visíveis (`***.***.123-**`). O número completo fica no sistema de origem (ERP/documento) e, na exportação ao titular, só depois de validação de identidade e confirmação do jurídico (§6).
- **Log técnico:** não pode conter JID, `chatKey`, `sessionId` com telefone, `chatId` de conversa, texto, transcrição, legenda nem segredo. Corrigir `runtime.ts:1017-1020,1123,1175-1179,2350`; por higiene de log, revisar também `mastra/index.ts:59` (loga o objeto de erro de `resolveRequestContext`; o telefone fixo está em `:55`).
- **Auditoria:** parar de gravar texto livre como `originalText` (`runtime.ts:1566-1572`) e telefone/`chatId` (`runtime.ts:1186-1202`; resposta manual do Admin em `product-routes.ts:957-967` e no ramo de falha `:986-991`); guardar hash ou referência ao pedido.
- **Teste automático:** um teste falha se telefone ou CPF completo aparecer em log, auditoria, evento ou resposta do Admin (contrato da `SAA-163a`).

### 4. Onde cada dado mora e quem acessa

- **Banco de governança (`governance-db`):** RLS ligada e forçada por Organização nas tabelas de dados pessoais (`0001_initial_governance_rls.sql:435-489`, além das migrations `0003`, `0006` e RLS FORCE em `0007_whatsapp_layer.sql:37-40`, `0008_equipes_modelo_fazenda.sql:97-99`, `0009_whatsapp_conversas.sql:101-111` e `0011_numero_maxima_grupos.sql:119-133`); operador interno obrigatório no Admin (`SAA-95a`).
- **Lacuna de autorização por Organização (pré-requisito da `SAA-163c` e de cliente externo):** o middleware exige operador interno ativo (`app.ts:397-419`), mas as rotas por Organização do Admin só chamam `requireOrg(orgId)` (`product-routes.ts:236-243`, usado em `:340, :439, :899, :999, :1085, :1195`; e `app.ts:647-656` lê telas-vermelhas sem Carteira/Nível), sem conferir Carteira/Nível do operador por rota; o filtro por Carteira só existe na UI (`Providers.tsx:85-87`). Isso vale para todas as rotas por Organização do Admin (conversas, respostas, exportação, usuários, grupos, concessões, agendamentos etc.). Nenhuma exportação ou exclusão da `SAA-164` pode nascer sobre esse padrão: toda leitura, exportação e exclusão precisa de autorização por Organização (Carteira/Nível) na rota, operador registrado e auditoria do ato; a `SAA-163c` fecha essa lacuna em todas as rotas do Admin.
- **Memória, traces e workflows (schema `mastra`) e fila pg-boss** ficam fora do RLS de governança. Toda consulta **deve** usar `organization_id` (conferido só em `memory.ts:77-78`; verificar tabela e coluna por tabela na `SAA-165a`). A Observability usa `MastraStorageExporter` sem `SensitiveDataFilter` (`runtime.ts:701-711`): spans, traces, snapshots e working memory podem duplicar conteúdo e precisam entrar no inventário, no `SensitiveDataFilter` e no expurgo da conversa. O pg-boss não é usado em produção na Vercel (`runtime.ts:525-527`); se um dia rodar em servidor persistente, o payload (7 a 14 dias, `queue.ts:71-73,95-113`) segue o §2.
- **Credenciais:** só no cofre cifrado já existente (`concessoes_ferramenta.encrypted_secret` e `provedores_llm.encrypted_api_key`, `schema.ts:420-421,436-439,746-753`, `vault.ts:1-18`); o ADR-0021 (#25, Contrato de capacidade por Organização) só descreve esse cofre, sem regra nova; nunca em log, PDF, Radar, contrato ou chat.
- **Quem acessa:** runtime `maxima_app` (RLS); operadores internos pelo Admin (com a autorização por Organização da `SAA-163c`); equipe Vercel (OWNER), administradores do Supabase e root/Docker da VPS, que enxergam segredos, volumes ou logs. Esses acessos administrativos entram no inventário da `SAA-165a` e na revisão de segurança antes do 1º cliente externo.
- **Integrações e subprocessadores:** o conteúdo necessário vai aos fornecedores de modelos de IA configurados (Anthropic, Google, OpenAI, DeepSeek, Groq; modelos abertos por fornecedor a definir; endpoint `openai_compativel` só com avaliação do dono), à transcrição (Groq; Whisper/Speaches na VPS como reserva), ao WhatsApp (Evolution API v2.3.7 self-hosted em produção hoje, ou WAHA no desenho aceito), ao Open Finance (Pluggy) e à hospedagem (Vercel, região `gru1`; banco no Supabase). O OpenRouter foi descartado para tráfego sensível (`ADR-0009`). O "zero data retention" está **declarado no ADR-0009:13**; não foi confirmado em contrato, e o jurídico do dono precisa confirmar. **Armazenamento de mídia em Supabase é previsão do ADR-0002, não está ativo:** hoje o app processa bytes em memória (`media.ts:156-254,210-305`) e não cria bucket; se houver bucket no futuro, nomear fornecedor e região. Imagens e PDFs podem ir como anexo multimodal ao modelo (`ADR-0013`); antes do 1º cliente externo, o dono e o jurídico definem triagem/redação ou consentimento, e nenhum dado sensível vai ao modelo.

### 5. Segurança e incidentes

- Acesso mínimo: Admin só da equipe Máxima, operador autenticado e auditado, **autorização por Organização (Carteira/Nível) por rota** (`SAA-163c`), RLS por Organização e segredo de webhook obrigatório (`SAA-96`).
- Incidente com dado pessoal: parar o vazamento, avisar o dono e o Boss em até 24 h (proposta operacional, não veio da `SAA-162`/PRD), registrar em auditoria e, com o jurídico, comunicar titulares e ANPD quando couber.
- Dado de cliente em teste ou fixture é proibido (manual §5); testes usam só massa fictícia.

### 6. Pedidos do titular: exportar, corrigir e apagar (`SAA-164`)

1. **Como chega:** o titular pede pelo Max no WhatsApp ou ao responsável da Organização. O Max não decide: registra uma exceção no Admin para a equipe Máxima.
2. **Validação:** a equipe Máxima confere a identidade com o responsável da Organização (para evitar engenharia social) e registra operador, motivo e data. O pedido passa pela autorização por Organização (`SAA-163c`).
3. **Exportar:** ato auditado. Entrega em JSON/CSV o que temos daquela pessoa: cadastro, papéis, mensagens dentro do prazo de guarda, GPS, mídia e transcrição, memória e traces do schema `mastra`, pedidos de liberação, `solicitacoes_agente` (inclusive `motivo`), aprovações e auditoria em que ela aparece. A exportação de rotina sai com telefone e CPF mascarados; dados completos ao próprio titular só depois da validação de identidade e de confirmação do jurídico (o direito de acesso pleno pode conflitar com a máscara). Prazo interno proposto: 7 dias úteis (LGPD fala em 15 dias; confirmar com o jurídico).
4. **Corrigir e confirmar:** o mesmo fluxo aceita correção de dados cadastrais (LGPD art. 18, III) e confirmação de tratamento (art. 18, II), com trilha de quem pediu, quem validou e o que mudou.
5. **Apagar:** exige dupla confirmação no Admin (2 operadores), motivo e **OK do dono antes da primeira execução real** (exclusão de dados é portão do dono). Apaga ou anonimiza, com caminho privilegiado quando a tabela for imutável: nome, telefone, e-mail, mensagens e conversas (`whatsapp_conversas.chat_id`, `titulo`, `contato_nome`, `contato_telefone`, `ultima_mensagem_preview`, `observacoes_operador`; `whatsapp_mensagens.texto`, `texto_transcrito`, `remetente_nome`, `remetente_telefone`, `erro_entrega`, `raio_x`, `eventos`), transcrições, mídia, organograma, preferências, memória, threads/spans/traces/snapshots do schema `mastra`, GPS, PII de `solicitacoes_agente` (`solicitante_nome`, `solicitante_telefone`, `chat_id`, `session_id`, `descricao`, `motivo`), campos de texto livre de `telas_vermelhas` (`resumo`, `acao_irreversivel`, `payload_executor`/`hitlRequests`, `aprovacoes[].justificativa`, `executorText`, `toolLog`, `parecer_auditor`), `whatsapp_participantes` (`participante` JID/LID, `telefone`, `nome`), `sessoes_waha` (`phone_number`, `push_name`, `lid`, `last_error`), `whatsapp_kits` (`administradores`, `itens`/`membros`/`naoAdicionados`/`nome`/`conviteUrl`, `solicitado_por`) e `originalText`/telefone/`chatId` da auditoria. Mantém só o mínimo legal: decisões financeiras e auditoria sem texto livre, com `usuarioId` pseudonimizado; registra o pedido e o que foi apagado.
6. **Recusa fundamentada:** se houver obrigação legal de guardar (ex.: documento fiscal) ou dado de terceiro, explica-se o que fica e por quê.
7. **Limites conhecidos:** `audit_logs` é append-only e sobrevive à exclusão da Organização (`0001:347-363`; `0005:18-19`) e `telas_vermelhas` é imutável por trigger; a `SAA-164b` precisa de um caminho privilegiado de anonimização (só com OK do dono) ou a auditoria nova já nasce sem dado pessoal. O expurgo vale no banco vivo; cópias em backup saem ao fim do prazo de backup definido (proposto 30 dias; hoje não confirmado).

### 7. Matriz de responsabilidades

| Papel | Responde por |
| :--- | :--- |
| Dono | Aprovar prazos, contratos, encarregado (DPO) e exclusão real; decidir quando retomar |
| Tech Lead | Este ADR, fatias e revisão de mudança na política |
| Backend, IA e Dados | Máscara (`SAA-163`), autorização por Organização (`SAA-163c`), exportar/corrigir/apagar (`SAA-164`), parar de gravar texto pessoal na auditoria e no histórico de comandos (ADR-0019) |
| Infra, DevOps e Plataforma | Inventário incluindo schema `mastra`, backups e logs; expurgo em modo relatório (`SAA-165`); `SensitiveDataFilter` |
| Revisor de Código e Segurança | Revisão reforçada em `SAA-163`, `SAA-164` e `SAA-165` (risco alto) |
| QA | Testes de máscara, autorização por Organização, exportação, exclusão e RLS, só com massa fictícia |

### 8. Fatias futuras (quando o dono retomar; nenhuma começa agora)

| Fatia | Conteúdo | Depende de |
| :--- | :--- | :--- |
| `SAA-163a` | Função única de máscara de telefone e CPF no logger, auditoria, eventos e Admin; ação explícita de revelar telefone com motivo e auditoria; teste que falha com dado completo; parar de gravar `originalText`, JID/telefone e `chatId` (inclusive na resposta manual, sucesso e falha, `product-routes.ts:957-967,986-991`) | este ADR; OK do dono para retomar |
| `SAA-163b` | Limpeza do que já está gravado com telefone/texto na auditoria e nos logs, com relatório antes | `SAA-163a` |
| `SAA-163c` | Autorização por Organização (Carteira/Nível) em **todas** as rotas por Organização do Admin, por rota, e auditoria de leitura/exportação; fecha a lacuna do §4 | este ADR; OK do dono para retomar |
| `SAA-164a` | Exportar dados de uma pessoa pelo Admin (JSON/CSV), com validação de identidade, trilha, correção cadastral e confirmação de tratamento; máscara por padrão; inclui GPS, mídia/transcrição, memória/traces do schema `mastra` e `solicitacoes_agente` | `SAA-163a`; `SAA-163c` |
| `SAA-164b` | Apagar/anonimizar a pedido, dupla confirmação e retenção mínima; cobertura de `raio_x`, `eventos`, preview, observações, `chat_id`/`titulo`/`contato_*`, `remetente_*`/`erro_entrega`, PII e `motivo` de `solicitacoes_agente`, `resumo`/`acao_irreversivel`/`hitlRequests`/`justificativa` e demais texto livre de `telas_vermelhas`, schema `mastra`, GPS, `whatsapp_participantes`, `sessoes_waha` e `whatsapp_kits`; execução real só com OK do dono | `SAA-164a`; OK do dono para execução real |
| `SAA-165a` | Inventário de conversas, mídia, schema `mastra` (tabelas/colunas/spans/traces, só leitura), `whatsapp_participantes`, `sessoes_waha`, `whatsapp_kits`, fila, backups e Evolution; `SensitiveDataFilter`; job em modo "só relatório" com papel read-only; `audit_logs` e `telas_vermelhas` bloqueados para expurgo automático; confirmar janela de backup | este ADR |
| `SAA-165b` | Expurgo automático conforme §2, por Organização; ligar só com OK do dono | `SAA-165a`; `SAA-163a` |

**D14 e piloto interno (decisões separadas):**

1. **Decisão vigente (D14):** a construção de `SAA-163..165` não começa sem OK do dono trazido pelo Boss; `SAA-162` vale só como desenho.
2. **Recomendação do Tech Lead:** não levar cliente externo sem `SAA-163a`, `SAA-163c`, `SAA-164a` e `SAA-165a`.
3. **Piloto interno** (Fazenda da Central + Financeiro): pode rodar com o mínimo já vigente e aviso interno aos participantes. Fechar o telefone cru no Admin e o `chatId` na auditoria antes do piloto é **recomendação** do Tech Lead, não condição criada por este ADR; se o dono quiser torná-la condição, isso precisa de decisão explícita dele trazida pelo Boss.

### 9. O que muda nos outros ADRs e no PRD

- **ADR-0019 (proposto no PR #23, ainda não na `main`):** decide que comandos e avisos do Pedido de Liberação ficam fora do histórico e que a auditoria não guarda texto livre; este ADR estende a regra a toda conversa e a todo log quando os dois estiverem na `main`.
- **ADR-0020 (proposto no PR #24, ainda não na `main`):** `envios_porteiro.conteudo` some ao enviar, bloquear ou expirar o adiado em 7 dias (e nunca existe em `registrar`; ADR-0020 §5/§9); o prazo de 12 meses para metadados é **proposta nova deste ADR**, não confirmação do ADR-0020.
- **ADR-0021 (proposto no PR #25, ainda não na `main`):** é o Contrato de capacidade por Organização; o §6 dele só descreve o cofre já existente (`encrypted_secret`/`vault.ts`), sem regra nova de credencial. Este ADR não depende do #25: a regra do cofre é a já vigente (`schema.ts:420-421,436-439,746-753`, `vault.ts:1-18`).
- **Ordem de merge:** `#23` e `#24` antes do `#27`; o `#25` segue em paralelo e não bloqueia este ADR. Se `#23` ou `#24` mudarem nomes de tabela, campos ou regras citados aqui, este ADR é ajustado antes do merge.
- **PRD §5.10 (P5):** o PRD diz "LGPD adiada, fora do plano" e admite que "LGPD não está pronta". Este ADR concorda que a construção fica adiada por D14, mas registra a discordância do Tech Lead, já apontada pelo Boss: **não levar cliente externo sem o mínimo de `SAA-163a`, `SAA-163c`, `SAA-164a` e `SAA-165a`**. O piloto interno segue o §8.

## Alternativas consideradas e descartadas

| Alternativa | Motivo da rejeição |
| :--- | :--- |
| Guardar tudo para sempre | Aumenta o risco e o custo; conversa não precisa de texto completo para sempre |
| Apagar tudo em 30 dias | Perde prova de decisão financeira e contexto do ciclo mensal |
| Anonimizar tudo desde o início | Impede o responsável de decidir e o Max de cumprir o pedido |
| Tela ou link para o titular pedir exclusão | Contra D1 (100% WhatsApp); o pedido entra pelo Max ou pela Organização e a equipe Máxima atende no Admin |
| Criptografar todos os campos | Credencial já fica no cofre; o resto se protege com RLS, máscara e prazo. Reavaliar se aparecer dado sensível |
| Expurgo automático já, sem relatório | Exclusão é irreversível e exige OK do dono; primeiro medir |

## Consequências

**Positivas**

- Prazos, máscara, autorização por Organização, exportação e exclusão saem de "a definir" para um contrato testável.
- O mínimo de privacidade vale desde já (cofre, Admin interno, RLS, comandos fora do histórico) e o que falta fica fatiado, incluindo a autorização por Carteira/Nível nas rotas do Admin e os traces do schema `mastra`.
- Cliente externo não entra sem política escrita, inventário, autorização por Organização e relatório de expurgo.

**Negativas**

- Sem construção (D14), as lacunas continuam: conversa sem prazo, auditoria com texto livre, logs com JID, exportação do Admin com telefone completo, leitura cruzada entre Organizações por rota sem Carteira/Nível e traces sem filtro de dado sensível.
- Alguns prazos (5 anos para decisões com dinheiro; 24 h da mídia; logs e backups de 30 dias) precisam de confirmação do jurídico e do dono e podem custar plano ou log drain.
- Expurgo em backup não é seletivo: o dado sai do banco vivo, mas leva até o prazo de backup definido (proposto 30 dias; hoje não confirmado) para sumir de todas as cópias.
