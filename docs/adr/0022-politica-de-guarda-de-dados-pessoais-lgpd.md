# ADR-0022: Política de guarda de dados pessoais (LGPD)

- **Status:** Proposta (design antecipado a pedido do Boss; **construção adiada pelo dono em D14**, ver §11. A recomendação do Tech Lead é retomar antes do 1º cliente externo.)
- **Data:** 2026-12-20
- **Autor:** Tech Lead Máxima
- **Issue Linear:** `SAA-162` (mãe `SAA-111`, cancelada por D14)
- **Spec de referência:** `/var/lib/openbot/OpenBot/Shared/empresa/produto/specs/max-prd-02-whatsapp-100-e-melhorias.md` §5.10
- **Decisões do dono:** `/var/lib/openbot/OpenBot/Shared/empresa/cerebro/10-decisoes/2026-12-20-max-100-whatsapp-admin-interno.md` (D1, D2, D5, D14)
- **Relação com outros ADRs:** respeita o ADR-0008 (sem banco de negócio), o ADR-0011 (meta da própria Organização), o ADR-0018 (origem em todo número), o ADR-0019 (comandos fora do histórico; identidade e quarentena), o ADR-0020 (Porteiro; conteúdo só enquanto adiado) e o ADR-0021 (credencial só no cofre).
- **Natureza:** política de produto e engenharia, não parecer jurídico. O jurídico do dono confirma bases legais, prazos e contratos antes do 1º cliente externo.

## Contexto

O Max roda 24/7 no WhatsApp e o Admin é só da equipe Máxima (D1 e D2). Para conversar, decidir travas e prestar contas, ele guarda dados de pessoas da Organização cliente (donos, gerentes, vaqueiros, consultores): nome, telefone, papel e nível, organograma, mensagens e transcrições de áudio, fotos, pedidos de liberação com valor e justificativa, auditoria e credenciais de integrações.

O dono adiou a LGPD em 20/12/2026 (D14): `SAA-111` e `SAA-162` a `SAA-165` ficaram fora do plano. O mínimo já é regra e continua valendo: credencial só no cofre, Admin só da equipe Máxima, sem dado pessoal em log, chat ou tabela compartilhada. Esse mínimo ainda não está 100% implementado: o Admin mostra telefone cru (`apps/admin-web/src/app/conversas/ConversasWhatsappView.tsx:788-791,993-995`) e a auditoria da resposta manual grava `chatId` (`apps/mastra-server/src/admin/product-routes.ts:957-967`). Este ADR deixa o desenho pronto para quando o dono mandar construir, sem autorizar nenhuma exclusão automática agora.

O que existe hoje (`origin/main` `eb9f8cc`):

| Dado | Onde fica hoje | Guarda hoje | Lacuna |
| :--- | :--- | :--- | :--- |
| Usuários e vínculos | `usuarios`, `usuario_papeis`, `carteiras` (`packages/governance-db/src/schema.ts:115-218`) | Sem prazo; excluir usuário é hard delete e não limpa referências (`apps/mastra-server/src/admin/product-routes.ts:364-369`) | Referências em conversas, pedidos e auditoria ficam |
| Ficha e organograma (até 150 pessoas) | `organizacoes.parametros_metodologia` (`schema.ts:77-80`; `packages/shared-types/src/metodologia.ts:103-140`) | Sobrescrito no lugar; sai só com a Organização | Nome, cargo e telefone completos no Admin e nas leituras |
| Conversas e mensagens | `whatsapp_conversas` e `whatsapp_mensagens` (`schema.ts:915-1008`; gravadas em `runtime.ts:990-1015,1151-1174`) | Sem TTL nem expurgo; Admin exporta telefone e texto completos (`product-routes.ts:996-1079`) | Texto, transcrição, legenda e telefone sem prazo |
| Memória do agente e fila | Schema `mastra` (`apps/mastra-server/src/memory/memory.ts:136-190`) e pg-boss (`packages/channel-whatsapp/src/queue.ts:71-73,95-113`) | Mastra sem TTL; pg-boss guarda o payload por 7 a 14 dias | Fora do RLS de governança |
| Dedup inbound | `whatsapp_inbound_dedup` (`schema.ts:262-276`) | Expurgo de 7 dias (`repository.ts:5594-5609`) | ADR-0019 pede ≥ 30 dias e frescor |
| Mensagens de grupo | `grupos_whatsapp` e `whatsapp_mensagens` | **90 dias** (mesmo da conversa; hoje não definido, `docs/adr/0015-numero-da-maxima-e-grupos-de-area.md:49`) | Apagar texto; manter metadados do grupo |
| PDF "Detalhes do pedido" | Gerado sob demanda (`SAA-76`/`SAA-130`) | Só o tempo do envio | Não guardar cópia; URL de mídia curta |
| Pedidos de liberação | `telas_vermelhas` (`schema.ts:575-623`) | Imutável por trigger, sem prazo | Texto livre e anexos para sempre |
| Pedidos de agente | `solicitacoes_agente` (`schema.ts:660-704`) | Sem prazo; descrição livre até 2000 caracteres | Sem prazo nem máscara |
| Auditoria | `audit_logs` (`schema.ts:709-728`) | Append-only (`0001_initial_governance_rls.sql:347-363`); sobrevive à exclusão da Organização (`0005:18-19`) | Guarda telefone/chatId e `originalText` completo (`runtime.ts:1566-1572`) |
| Credenciais | `concessoes_ferramenta.encrypted_secret` e `provedores_llm.encrypted_api_key` (`schema.ts:420-421,436-439,746-753`) | Cifradas AES-256-GCM (`packages/governance-db/src/vault.ts:1-18`), só escrita | Sem política de rotação |
| Logs técnicos | Logger do servidor | `redactSecrets` só cobre segredo/URL (`apps/mastra-server/src/env.ts:51-56`) | Pode conter JID/telefone (`runtime.ts:1017-1020,1175-1179`) |

Máscaras existentes: `mascararTelefone` (`apps/mastra-server/src/metodologia/tools.ts:104-106`) só é usada na auditoria da Ficha (`:296`); não existe máscara de CPF; chaves de API já são mascaradas (`repository.ts:2209`).

## Decisão

### 1. Escopo e princípios

1. **Minimização:** guardar só o necessário para governança, contexto da conversa e prestação de contas. Dado de negócio lido de ERP, planilha ou MCP **não é copiado** para o nosso banco (ADR-0008); fica só a origem e a data (ADR-0018).
2. **Finalidade:** contexto da conversa e operação do Admin (`SAA-147`), prova de quem decidiu (`ADR-0019`), auditoria e segurança. Nada é usado para crédito, RH, publicidade de terceiro ou decisão automatizada sobre pessoas.
3. **Dados sensíveis e proibidos:** nunca pedir nem guardar saúde, biometria, religião, política, orientação sexual ou vida pessoal. CPF só quando indispensável para nota, boleto ou cadastro fiscal, sempre mascarado em log, auditoria e Admin. No Pedido de Liberação, nunca conta bancária, chave Pix, CPF ou senha (ADR-0019 §9).
4. **100% WhatsApp para o titular:** o cliente não tem login. O titular pede pelo Max ou pela Organização, e a equipe Máxima atende pelo Admin (§6). Nenhuma tela ou link para cliente (D1).
5. **Responsabilidade:** a Organização cliente responde pelos dados dos seus usuários; o Max atua como operador e a Máxima responde pelos dados dos seus próprios operadores. O contrato de operador e a indicação do encarregado (DPO) ficam para o jurídico do dono antes do 1º cliente externo.
6. **Base legal (proposta, a confirmar pelo jurídico):** execução de contrato para operar o Max; exercício regular de direitos para auditoria e prevenção a fraude; consentimento apenas para publicação e marketing (quando houver); obrigação legal para documentos fiscais e financeiros.

### 2. Prazos de guarda (proposta; **decisão final é do dono**)

| Categoria | O que guarda | Prazo padrão proposto | Ao vencer |
| :--- | :--- | :--- | :--- |
| Conversa e transcrição | Texto em `whatsapp_mensagens`, `whatsapp_conversas` e threads do Mastra | **90 dias** para texto completo; resumo sem dado pessoal pode ficar até 12 meses | Apagar texto, transcrição, legenda e título; manter contagem e datas |
| Mídia não confirmada | Áudio, foto ou documento sem confirmação (`SAA-131`) | **24 h** | Descartar; hoje os bytes já são processados em memória (`packages/channel-whatsapp/src/media.ts:156-254`) |
| Evidência confirmada | Foto ou documento confirmado como prova de visita ou pedido | **12 meses** ou enquanto durar o plano/pedido, o que for maior | Descartar e guardar só a referência |
| Ficha e organograma | Nomes, cargos, telefones de pessoas da Organização | Enquanto a Organização estiver ativa | 30 dias após o encerramento, excluir ou anonimizar |
| Usuários | Nome, telefone, e-mail, papéis | Enquanto ativos | Desativado: remover nome, telefone e e-mail em 30 dias; auditoria mantém `usuarioId` pseudonimizado |
| Pedido de liberação | Pedido, valor, responsáveis, aprovações e justificativa | **5 anos** se envolve dinheiro (pagamento, compra, boleto, proposta); **12 meses** nos demais | Sanitizar texto livre e anexos; manter `codigo`, valor, decisão, hash e IDs |
| Auditoria | Eventos e decisões | **5 anos** (salvo obrigação maior) | Arquivar ou anonimizar; nunca guardar telefone completo nem texto livre |
| Pedidos de agente | `solicitacoes_agente` | **90 dias** após resolvidos | Apagar descrição livre; manter status e datas |
| Envios do Porteiro | `envios_porteiro` (ADR-0020) | Metadados **12 meses** | O `conteudo` some ao enviar ou bloquear; metadados expiram |
| Dedup inbound | `whatsapp_inbound_dedup` | **30 dias** (ADR-0019) | Expurgo automático |
| Playground | `playground_conversas` e turnos | **30 dias** ou quando o operador apagar | Cascata simples; só com dado fictício |
| Credenciais | `encrypted_secret`, chaves de LLM | Enquanto a Concessão ou o provedor estiver ativo | Revogar e apagar na remoção; rotação periódica a definir |
| Logs técnicos | Logger do servidor | **30 dias** | Sem telefone, CPF, texto ou segredo desde a origem (`SAA-163`) |
| Backups | Cópia do banco | **30 dias** em rotação | Expurgo não age em backup; a exclusão vale no banco vivo e o backup expira no prazo |

- Os prazos são configuráveis por Organização só no que a lei permitir; prazo menor vale sempre que o titular pedir (§6).
- **Nada é apagado sem job com trava e relatório.** O primeiro job (`SAA-165`) só lista o que apagaria; ligar a exclusão real e qualquer migration destrutiva exige OK do dono (manual v9).

### 3. O que é mascarado (base da `SAA-163`)

- **Função única de máscara** para telefone e CPF, usada no logger, na auditoria, nos eventos e nas respostas do Admin. Proposta de formato: telefone mantém DDI e últimos 4 dígitos (`+55 ** *****-1234`); CPF mantém só os 4 últimos (`***.***.123-**) ou a máscara que o jurídico preferir.
- **Nunca completo** em log, evento de auditoria, Radar do que falta, mensagem de exceção, PDF de detalhes ou chat. O Admin só mostra completo numa ação explícita de operador autenticado, auditada com motivo.
- **Log técnico:** não pode conter JID, `chatKey`, `sessionId` com telefone, texto de conversa, transcrição, legenda nem segredo. Corrigir os pontos de `runtime.ts:1017-1020,1175-1179` e `mastra/index.ts:59`.
- **Auditoria:** parar de gravar texto livre como `originalText` (`runtime.ts:1566-1572`) e telefone/chatId (`runtime.ts:1186-1202`); guardar hash ou referência ao pedido.
- **Teste automático:** um teste falha se um telefone ou CPF completo aparecer em log ou resposta do Admin (contrato da `SAA-163`).

### 4. Onde cada dado mora e quem acessa

- **Banco de governança (`governance-db`):** RLS ligada e forçada por Organização nas tabelas de dados pessoais (`0001_initial_governance_rls.sql:435-489`); operador da Máxima obrigatório no Admin (`SAA-95a`).
- **Memória do agente (schema `mastra`) e fila pg-boss** ficam fora do RLS de governança: toda consulta usa `organization_id` e a retenção segue a tabela do §2. Backups e logs do provedor de hospedagem entram no inventário da `SAA-165`.
- **Credenciais:** só no cofre cifrado (ADR-0021); nunca em log, PDF, Radar, contrato ou chat.
- **Integrações e subprocessadores:** o conteúdo necessário vai ao provedor de LLM configurado (Anthropic, Google, OpenAI, modelos abertos, DeepSeek ou Groq, com "zero data retention" contratual alegado em `ADR-0009` e `ADR-0014`; endpoint `openai_compativel` só com avaliação do dono), à transcrição (Groq; Whisper/Speaches na VPS como reserva), ao provedor de WhatsApp (Evolution API self-hosted ou WAHA Plus), ao Open Finance (Pluggy), ao armazenamento de mídia (Supabase) e à hospedagem (Vercel, região `gru1`). Imagens e PDFs podem ir como anexo multimodal ao modelo (`ADR-0013`). O OpenRouter foi descartado para tráfego sensível (`ADR-0009`). Antes do 1º cliente externo, o dono lista os subprocessadores e confirma com o jurídico contrato, transferência internacional e o que pode ir ao modelo; nenhum dado sensível vai ao modelo.

### 5. Segurança e incidentes

- Acesso mínimo: Admin só da equipe Máxima, operador autenticado e auditado; RLS por Organização; segredo de webhook obrigatório (`SAA-96`).
- Incidente com dado pessoal: parar o vazamento, avisar o dono e o Boss em até 24 h, registrar em auditoria e, com o jurídico, comunicar titulares e ANPD quando couber.
- Dado de cliente em teste ou fixture é proibido (manual §5); testes usam só massa fictícia.

### 6. Pedidos do titular: exportar e apagar (`SAA-164`)

1. **Como chega:** o titular pede pelo Max no WhatsApp ou ao responsável da Organização. O Max não decide: registra uma exceção no Admin para a equipe Máxima.
2. **Validação:** a equipe Máxima confere a identidade com o responsável da Organização (para evitar engenharia social) e registra operador, motivo e data.
3. **Exportar:** entrega em JSON/CSV o que temos daquela pessoa: cadastro, papéis, mensagens dentro do prazo de guarda, pedidos, aprovações e auditoria em que ela aparece (com telefone mascarado). Prazo interno proposto: 7 dias úteis (LGPD fala em 15 dias; confirmar com o jurídico).
4. **Apagar:** exige dupla confirmação no Admin (2 operadores), motivo e **OK do dono antes da primeira execução real** (exclusão de dados é portão do dono). Apaga ou anonimiza: nome, telefone, e-mail, mensagens, transcrições, mídia, organograma, preferências e memória do agente. Mantém só o mínimo legal: decisões financeiras e auditoria sem texto livre, com `usuarioId` pseudonimizado; registra o pedido e o que foi apagado.
5. **Recusa fundamentada:** se houver obrigação legal de guardar (ex.: documento fiscal) ou dado de terceiro, explica-se o que fica e por quê.
6. **Limite conhecido:** `audit_logs` é append-only e sobrevive à exclusão da Organização (`0001:347-363`; `0005:18-19`). A `SAA-164` precisa de um caminho privilegiado de anonimização (só com OK do dono) ou a auditoria nova já nasce sem dado pessoal.

### 7. Matriz de responsabilidades

| Papel | Responde por |
| :--- | :--- |
| Dono | Aprovar prazos, contratos, encarregado (DPO) e exclusão real; decidir quando retomar |
| Tech Lead | Este ADR, fatias e revisão de mudança na política |
| Backend, IA e Dados | Máscara (`SAA-163`), exportar/apagar (`SAA-164`), parar de gravar texto pessoal na auditoria e no histórico de comandos (ADR-0019) |
| Infra, DevOps e Plataforma | Inventário e expurgo em modo relatório (`SAA-165`), backups e logs |
| Revisor de Código e Segurança | Revisão reforçada em `SAA-163`, `SAA-164` e `SAA-165` (risco alto) |
| QA | Testes de máscara, exportação, exclusão e RLS, só com massa fictícia |

### 8. Fatias futuras (quando o dono retomar; nenhuma começa agora)

| Fatia | Conteúdo | Depende de |
| :--- | :--- | :--- |
| `SAA-163a` | Função única de máscara de telefone e CPF no logger, auditoria e Admin; teste que falha com dado completo; parar de gravar `originalText` e JID | este ADR; OK do dono para retomar |
| `SAA-163b` | Limpeza do que já está gravado com telefone/texto na auditoria e nos logs, com relatório antes | `SAA-163a` |
| `SAA-164a` | Exportar dados de uma pessoa pelo Admin (JSON/CSV), com validação de identidade e trilha | `SAA-163a` |
| `SAA-164b` | Apagar/anonimizar a pedido, dupla confirmação e retenção mínima; execução real só com OK do dono | `SAA-164a` |
| `SAA-165a` | Inventário de conversas, mídia (WAHA/storage), memória Mastra, fila e backups; job em modo "só relatório" | este ADR |
| `SAA-165b` | Expurgo automático conforme §2, por Organização; ligar só com OK do dono | `SAA-165a`; `SAA-163a` |

### 9. O que muda nos outros ADRs e no PRD

- **ADR-0019:** já decide que comandos e avisos do Pedido de Liberação ficam fora do histórico e que a auditoria não guarda texto livre; este ADR estende a regra a toda conversa e a todo log.
- **ADR-0020:** `envios_porteiro.conteudo` some ao enviar ou bloquear (já previsto); a política confirma que metadados expiram em 12 meses.
- **PRD §5.10 (P5):** o PRD diz "LGPD adiada, fora do plano" e admite que "LGPD não está pronta". Este ADR concorda que a construção fica adiada por D14, mas registra a discordância do Tech Lead, já apontada pelo Boss: **não levar cliente externo sem o mínimo de `SAA-163a`, `SAA-164a` e `SAA-165a`**. O piloto interno (Fazenda da Central + Financeiro) pode rodar com o mínimo já vigente e com aviso interno aos participantes; mesmo no piloto, o telefone cru no Admin e o `chatId` na auditoria precisam fechar na `SAA-163a`.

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

- Prazos, máscara, exportação e exclusão saem de "a definir" para um contrato testável.
- O mínimo de privacidade vale desde já (cofre, Admin interno, RLS, comandos fora do histórico) e o que falta fica fatiado.
- Cliente externo não entra sem política escrita, inventário e relatório de expurgo.

**Negativas**

- Sem construção (D14), as lacunas continuam: conversa sem prazo, auditoria com texto livre, logs com JID e exportação do Admin com telefone completo.
- Alguns prazos (5 anos para decisões com dinheiro) precisam de confirmação do jurídico.
- Expurgo em backup não é seletivo: o dado sai do banco vivo, mas leva até 30 dias para sumir de todas as cópias.
