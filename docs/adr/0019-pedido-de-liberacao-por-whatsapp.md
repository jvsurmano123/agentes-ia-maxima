# ADR-0019: Pedido de Liberação por WhatsApp

- **Status:** Proposta (vira Aceita no merge; risco alto com checagem dupla no Portão 2: CI verde no SHA + QA com banco/E2E + revisão de segurança do Revisor. OK do dono só para migration destrutiva, envio real a pessoas e pagamento.)
- **Data:** 2026-12-20
- **Autor:** Tech Lead Máxima
- **Issue Linear:** `SAA-113` (mãe `SAA-102`)
- **Modelo de ameaças:** `/var/lib/openbot/OpenBot/Shared/empresa/produto/specs/max-saa-121-modelo-ameaca-liberacao-whatsapp.md` (`SAA-121`, anexo obrigatório; critério de aceite de `SAA-115..118`)
- **Plano de testes e ataque:** `/var/lib/openbot/OpenBot/Shared/empresa/produto/specs/max-saa-120-plano-teste-ataque-liberacao-whatsapp.md` (`SAA-120`)
- **Spec de referência:** `/var/lib/openbot/OpenBot/Shared/empresa/produto/specs/max-prd-02-whatsapp-100-e-melhorias.md` (§5.1 e §10), `/var/lib/openbot/OpenBot/Shared/empresa/produto/specs/max-saa-114-fluxo-pedido-de-liberacao.md` (Design) e `/var/lib/openbot/OpenBot/Shared/empresa/produto/specs/max-saa-131-confirmacao-e-pendencias.md`
- **Decisões do dono:** `/var/lib/openbot/OpenBot/Shared/empresa/cerebro/10-decisoes/2026-12-20-max-100-whatsapp-admin-interno.md` (D1 a D18)
- **Relação com outros ADRs:** complementa o ADR-0007 (auditoria em 3 camadas) e o ADR-0017 (salvaguardas); altera em parte o ADR-0018 (PDF da trava); todo envio usa o ADR-0020 (Porteiro de Envio).

## Contexto

O dono decidiu em 20/12/2026 (D1 a D3) que o Max é 100% WhatsApp: o cliente não tem tela, link nem painel, e o único painel é o Admin interno da equipe Máxima. Hoje a trava humana funciona assim:

- A auditoria em 3 camadas abre um registro em `telas_vermelhas` (`packages/governance-db/src/schema.ts:575`, status `aberta | aprovada | rejeitada | expirada`), com o motivo escolhido em `apps/mastra-server/src/workflows/three-layer-audit.ts:284`.
- A decisão é aplicada pela regra pura `aplicarDecisaoTelaVermelha` (`packages/governance-db/src/rules.ts:214`): nível mínimo, uma decisão por pessoa, dupla B2B com Organizações diferentes e qualquer rejeição encerra.
- Quem decide usa só a rota do Admin `POST /organizacoes/:orgId/telas-vermelhas/:id/decidir` (`apps/mastra-server/src/app.ts:657`), que grava a decisão e retoma o workflow (`apps/mastra-server/src/runtime.ts:780` e `:805`).
- Depois de aprovada, o `step-5-liberacao` (`three-layer-audit.ts:603`) libera **uma** execução com token de uso único, presa ao `payloadHash` do conteúdo (`packages/tool-registry/src/hitl.ts:25` e `:71-80`).
- No WhatsApp a pessoa só recebe "🟥 Tela Vermelha aberta…" (`runtime.ts:1874`) e não tem onde decidir.

Como o cliente não entra no Admin, toda trava dele fica parada. Levar a decisão para o privado do WhatsApp torna o **número de telefone um fator de identidade** para liberar pagamento, compra ou proposta abaixo da margem. Por isso a mudança é de **risco alto** e as regras abaixo valem antes de qualquer código.

## Decisão

### 1. Regras que valem sempre

1. O Pedido de Liberação acontece só no **privado**. Nada é decidido em grupo.
2. A identidade é só o telefone canônico (`usuarios.telefone_whatsapp`) de um **usuário ativo**, que esteja na lista de responsáveis do pedido e tenha o nível exigido **na hora da decisão**.
   - O 9º dígito é canonicalizado **na escrita** (E.164 com 9º dígito): um número tem um único cadastro e o lookup casa um único usuário, sem casamento por variante (`gerarVariantesTelefoneBr`, `rules.ts:90`, deixa de ser regra de identidade).
   - `@lid` **nunca** vira telefone por extração de dígitos: só vale se o payload trouxer o telefone alternativo confiável (`remoteJidAlt`/`senderPn`) ou o mapeamento de participante existente, e o número resolvido for o cadastrado. `pushName` nunca autoriza.
   - Número novo ou trocado só fica elegível depois de **verificação de posse** e **quarentena de 24 h** (§4).
3. Só vale **texto puro digitado pela própria pessoa**. O leitor recusa mensagem encaminhada (`isForwarded`), editada (`isEdited`), resposta citada, qualquer mídia (inclusive legenda de foto), transcrição de áudio, reação e figurinha; frases soltas ("pode sim", "ok") nunca liberam. Os campos novos entram em `InboundChannelMessage` (`packages/shared-types/src/channel.ts`) e nos drivers.
4. Liberar tem **2 passos** (`LIBERA <código>` e depois `SIM`). Negar tem **1 passo** (`NEGA <código>`).
5. **Silêncio nunca libera.** Sem resposta, o pedido expira e nada é feito.
6. **Uma liberação vale para uma ação com um conteúdo.** Se o conteúdo mudar, o pedido cai e nasce outro com código novo.
7. "parar" e "pausar" (ADR-0020) **não** desligam o Pedido de Liberação.
8. Nenhuma mensagem ao cliente fala em tela, link, painel, Admin ou "Tela Vermelha". O nome visível é **Pedido de Liberação** (D3).
9. Responsáveis e escalonamento vêm **só** da configuração reservada `liberacao` + `usuarios`/`papeis` ativos; nunca do `organograma` que `registrar_na_ficha` grava (ameaça D4). Mudança de `liberacao` é só pelo Admin, com operador auditado; trocar responsáveis ou limite da dupla exige dupla aprovação interna e invalida esperas e pedidos abertos.
10. **Privacidade:** turnos de comando e mensagens do fluxo não entram no histórico de conversas (`whatsapp_mensagens`) nem em log técnico; a auditoria guarda telefone mascarado e nunca o texto livre.
11. **Execução:** `payloadHash` é obrigatório na liberação vinda do WhatsApp; o consumo do token e a execução são atômicos no banco. `falhou` ou `incerto` nunca repetem sozinhos.

### 2. Leitor determinístico antes do agente

- Toda mensagem privada recebida passa, logo depois da identificação da pessoa (`resolveRequestContext`, `runtime.ts:1215`), por um **leitor determinístico de comandos**. Se for comando de liberação, ele responde e **o agente de IA não é chamado**.
- O leitor só aceita texto puro digitado no privado: recusa `isForwarded`, `isEdited`, resposta citada, mídia (inclusive legenda), transcrição de áudio, reação e figurinha (M24 ou silêncio), e ignora eco `fromMe` (ameaça A13). A transcrição de áudio (`channel-whatsapp/src/media.ts:56-120`) nunca chega ao leitor.
- **Replay:** dedup atômico por `(organização, sessão, messageId)` persistido no banco e retido por **≥ 30 dias** (hoje a retenção é de 7 dias, `repository.ts:5594`); comando com `timestamp` mais antigo que a janela de frescor (15 min) é recusado sem alterar estado.
- Gramática fechada, sem diferença de maiúscula ou acento: `LIBERA <cód>`, `NEGA <cód>`, `DETALHES <cód>`, `SIM`, `SIM <cód>`, `NÃO`/`NAO`. Fora disso a mensagem segue o fluxo normal, com as exceções da tabela do §6.
- **Nenhuma ferramenta do agente libera ou nega.** Um teste de arquitetura falha se alguma tool registrada chamar a decisão de liberação.
- Idempotência: a mesma mensagem reenviada pelo WhatsApp não decide duas vezes (`whatsapp_inbound_dedup`, `schema.ts:262`) e cada pessoa decide uma vez por pedido (`APROVADOR_DUPLICADO`, `rules.ts:20`).

### 3. Código do pedido

- 4 caracteres de um alfabeto de 31 símbolos (dígitos 2 a 9 e letras sem `I`, `L` e `O`), sorteados com gerador criptográfico, **únicos entre todos os pedidos abertos de todas as Organizações** (índice único parcial) e **não reutilizados na mesma Organização por 30 dias** (histórico).
- Código errado, de outra pessoa, de outra Organização ou sem permissão recebem **a mesma resposta neutra** (M20) e vão para a auditoria. A resposta não revela se o código existe.
- 5 códigos errados do mesmo número em 1 hora, persistidos no banco, geram alerta para a equipe Máxima na lista de exceções do Admin (`SAA-148`). Não há bloqueio automático do número, porque travaria liberações legítimas.

### 4. Quem decide

Padrão por tipo de trava (D15 e Design `SAA-114` §3). A Ficha da Organização pode trocar o responsável (§13).

| Trava | Como aparece no código | Recebe o pedido | Sobe para (3 h) | Origem |
| :--- | :--- | :--- | :--- | :--- |
| Pagamento ou compra | `pagamento_bancario`, `fechamento_compra` | Dono | ninguém; a Máxima só acompanha | Dono (D15) |
| Margem ou piso | `envio_proposta_abaixo_margem`; motivo `violacao_margem_minima` | Gerente | Dono | Dono (D15) |
| Auditor discorda | motivo `divergencia_cross_model` | Equipe Máxima, nunca o cliente | Gestor da Máxima | Dono (D15) |
| Pedido B2B | `confirmacao_pedido_b2b`; motivo `dupla_aprovacao_b2b` | 1 da fazenda e 1 da Máxima | nível acima de cada lado | PRD e Design |
| Boleto ou nota | `emissao_boleto`, `prorrogacao_boleto`, `emissao_fiscal` | Dono | ninguém; a Máxima só acompanha | Padrão provisório (Design) |
| Publicação | `publicacao_marketing` | Gerente | Dono | Padrão provisório (Design) |
| Agente de teste | `ativacao_agente_sandbox`; motivo `aprovacao_agente_sandbox` | Equipe Máxima | Gestor da Máxima | Padrão provisório (Design) |
| Regra determinística sem ação irreversível | motivo `violacao_regra_deterministica` | Dono | ninguém | Padrão provisório (Tech Lead) |

"Padrão provisório" vale até o dono confirmar ou trocar; a troca é feita na Ficha, sem código novo.

- **Ordem:** se o auditor discordou, a equipe Máxima resolve primeiro. Se ela liberar e a ação também for irreversível, nasce um Pedido de Liberação normal para o responsável do cliente (código novo, mesmo conteúdo). Se ela negar, nada é feito e quem pediu é avisado. Para isso o pedido passa a guardar `auditor_divergiu`, porque hoje o motivo de ação irreversível esconde a divergência (`three-layer-audit.ts:284`).
- **Quem é quem (fonte de autoridade):** a lista de responsáveis e o escalonamento vêm só da configuração reservada `liberacao` (validada por Zod, server-only) + `usuarios`/`papeis` ativos. "Dono" são as pessoas indicadas como dono nessa configuração; sem indicação, todos os usuários ativos com Nível 4 da Organização. "Gerente" é o papel indicado nela; sem indicação, vale o Dono. "Equipe Máxima" são os consultores com Carteira sobre a Organização (`carteiras`, `schema.ts:193`). "Gestor da Máxima" é o papel indicado na Ficha da Organização interna. O `organograma` gravado por `registrar_na_ficha` **não** dá autoridade (ameaça D4).
- **Número novo ou trocado:** só via Admin, nunca por mensagem nem pelo agente; registro com operador autenticado, motivo e números antigo/novo mascarados; **dupla aprovação interna** (2 operadores) para trocar telefone ou conceder Nível 4; **verificação de posse** do número novo (desafio de uso único, TTL curto, sem valor/pedido no texto); **quarentena de 24 h**; aviso ao número antigo e à fila de exceções; a troca **invalida esperas e pedidos abertos** do usuário, e o número antigo para de decidir. Responsável sem número verificado não recebe o aviso (M01): quem pediu recebe M22 e o pedido vai para a fila do Admin.
- **Nível:** o nível mínimo do pedido passa a ser o do papel responsável (hoje é sempre 4, `three-layer-audit.ts:566`), nunca abaixo de 2. Nível 0 (Leitura) e Nível 1 (Coleta) nunca liberam. O nível é conferido de novo no `SIM`.
- **Revalidação:** no `LIBERA`, no `SIM` e na 2ª aprovação o servidor relê do banco usuário ativo, telefone, nível, papel, responsabilidade e hash. Desativar o usuário ou revogar papel limpa as esperas abertas e invalida os pedidos em que ele é responsável (ameaças A2, A9 e E7).
- **Vários responsáveis:** quando o pedido vai para mais de uma pessoa (ex.: dois donos), a primeira decisão válida resolve e as outras recebem M18.
- **Quem pediu** pode liberar o próprio pedido se for responsável; conta como uma pessoa. Acima do limite da dupla continua precisando de uma segunda pessoa. O Admin marca "quem pediu = quem liberou" como exceção visível.
- **Sem nível acima** (já é o dono): novo lembrete e o pedido aparece na fila do Admin. A equipe Máxima cobra, mas não aprova.
- **Sem responsável ou sem número cadastrado:** quem pediu recebe M22 e o pedido vai para a fila do Admin. Depois de corrigir o cadastro, a equipe Máxima pode **reenviar o aviso**. O Admin nunca libera nem nega pedido de cliente.

### 5. Dupla liberação

- Valor **acima de R$ 50.000,00** (D17) exige **2 pessoas diferentes**: R$ 50.000,00 exatos pedem 1 pessoa, R$ 50.000,01 pedem 2. As duas recebem o aviso juntas. A mesma pessoa conta uma vez.
- O valor é lido de forma determinística do conteúdo da ação, em centavos (`valor_centavos`), nunca pelo modelo. Se a ação mexe com dinheiro e o valor não pode ser lido, conta como acima do limite.
- Segunda pessoa: a indicada na Ficha; sem indicação, outro usuário com Nível 4; sem ninguém de Nível 4, um de Nível 3. Sem segunda pessoa, o pedido fica aberto, vai para a fila do Admin e expira. **Nunca libera com uma pessoa só.**
- B2B continua exigindo uma pessoa de cada Organização (`B2B_ORGANIZACAO_DUPLICADA`, `rules.ts:21`). B2B acima de R$ 50.000,00 junta as duas regras e continua bastando 1 pessoa da fazenda + 1 da Máxima, porque já são 2 pessoas diferentes (resposta Q3 da `SAA-120`).
- Qualquer `NEGA` derruba o pedido, mesmo depois da primeira liberação.
- O limite é configurável por Organização (`SAA-118`); o padrão é R$ 50.000,00.

### 6. Estados e comandos

| Estado (Design) | `status` no banco | Como se sabe |
| :--- | :--- | :--- |
| Aberto | `aberta` | aviso enviado, sem espera aberta |
| Confirmando | `aberta` | espera `confirmar` aberta em `liberacao_esperas` |
| Falta a 2ª pessoa | `aberta` | 1 registro em `aprovacoes` e `required_approvers = 2` |
| Liberado | `aprovada` | decisão aplicada |
| Negado | `rejeitada` | decisão aplicada |
| Expirado | `expirada` | prazo de 12 h vencido |
| Substituído | `substituida` (valor novo) | o conteúdo mudou (§7) |

- Transições que faltavam no diagrama do Design (Q2 da `SAA-120`): **Confirmando → Expirado** (o prazo de 12 h vence com uma espera aberta: a espera é cancelada e o pedido vira `expirada`) e **Falta a 2ª pessoa → Substituído** (o conteúdo muda depois de uma aprovação parcial: o pedido vira `substituida` e as aprovações parciais não valem). Qualquer estado aberto vai a `expirada` quando o prazo vence e a `substituida` quando o hash muda.

Depois de liberado, a execução grava `resultado_execucao`: `concluido`, `falhou` ou `incerto`.

| A pessoa escreve | O que acontece | Resposta (Design §5) |
| :--- | :--- | :--- |
| `LIBERA K7Q2` | Confere pessoa, nível, código, estado e conteúdo. Abre uma espera de confirmação de 10 min. **Nada é executado.** | M05 |
| `SIM` | Vale só se a pessoa tem **uma** confirmação de liberação esperando há menos de 10 min **e** nenhuma confirmação de dados da `SAA-131` aberta. Se houver as duas, nada acontece e o Max pergunta qual (C11). | Executa e avisa (M07, M09 ou M08); M17 se falta a 2ª pessoa |
| `SIM K7Q2` | Resolve a confirmação daquele código, mesmo com mais de uma esperando. | Igual ao `SIM` |
| `NÃO`, outra mensagem ou 10 min sem resposta | Cancela só a confirmação; o pedido continua aberto. | M06 |
| `NEGA K7Q2` | Nega na hora e cancela a ação. Depois pede o motivo: o próximo texto em até 10 min, se não for comando, é o motivo. | M10, M11 e M12 |
| `DETALHES K7Q2` | Envia o PDF "Detalhes do pedido" (§10). Não muda o prazo. | M23 |
| "libera" ou "pode sim" sem código | Pede o código e lista até 3 pedidos abertos da pessoa. | M19 |
| Código já decidido ou expirado | Informa a situação. | M21 |
| Áudio, reação ou figurinha em resposta ao pedido | Não decide. | M24 |
| Comando escrito em grupo | Nada no grupo; se for responsável, resposta no privado. | M25 |

- No `SIM` o servidor confere de novo nível, prazo e conteúdo (§7), aplica `aplicarDecisaoTelaVermelha` e retoma o workflow pelo mesmo caminho que o Admin usa hoje (`runtime.ts:780` e `:805`).
- `NEGA` segue a ordem do Design: nega primeiro, pergunta o motivo depois. Isso supera o texto do PRD §5.1 ("pede motivo e cancela"), para a negação nunca depender de uma segunda mensagem.

### 7. Conteúdo travado

- O pedido guarda `payload_hash` (mesmo cálculo de `hashPayload`, `hitl.ts:25`) quando nasce.
- O hash é recalculado antes de mandar M05 e de novo no `SIM`. Se mudou, o pedido vira `substituida`, a pessoa recebe M26 e nasce um pedido novo com código e prazo novos.
- A execução continua de uso único, com token e conferência do hash no `step-5-liberacao`. **Endurecimento obrigatório (C3, G1 e G2):** `payloadHash` deixa de ser opcional em `hitl.ts:80` e passa a ser obrigatório; o consumo do token e a execução são **atômicos no banco** (`executada_em`, `resultado_execucao`, único por pedido) em vez do `Set` em memória (`hitl.ts:82`); o claim acontece antes de chamar o executor; conferir `toolId`, Organização e hash.
- `falhou`: quem liberou e quem pediu recebem M08; nova tentativa precisa de **novo pedido**, sem retry automático.
- `incerto` (não se sabe se a ação saiu): **nunca** repetir sozinho; avisar quem liberou e abrir exceção no Admin para a equipe Máxima conferir.

### 8. Prazos e horário

- Prazos do dono (D16), configuráveis por Organização (`SAA-117`): lembrete em 1 h (M13), sobe um nível em 3 h (M14 ao superior e M15 ao primeiro, que ainda pode responder) e expira em 12 h (M16).
- Mensagens disparadas por um fato ou por uma pessoa (M01, M03, M04, M22, M26 e as respostas a comandos) saem na hora, a qualquer hora.
- Mensagens disparadas pelo relógio (M13, M14, M15 e M16) respeitam o horário permitido do Porteiro (ADR-0020); fora dele saem na abertura seguinte.
- O prazo de 12 h corre direto, sem pausa à noite (Design §9). Risco aceito: um pedido aberto à noite pode expirar antes de alguém ver; quem pediu é avisado e pode pedir de novo.
- Os relógios rodam no agendador com a trava atômica da `SAA-97`, para não disparar duas vezes.

### 9. Envio e textos

- Todo envio passa pelo Porteiro (ADR-0020) com as classes `liberacao` (aviso e respostas, sai na hora) e `liberacao_relogio` (lembrete, subida e expiração). Volume, "parar" e "pausar" **nunca** barram essas classes.
- Textos M01 a M26 e limites de preenchimento são os do Design (`SAA-114` §5 e §8): até 600 caracteres e nunca conta bancária, CPF, chave Pix, senha ou dado de saúde.
- Botões do WhatsApp ficam para o futuro: o canal só manda texto e anexo (`OutboundChannelMessageSchema`, `packages/shared-types/src/channel.ts:53`), e botão nunca substitui o `SIM` digitado.
- **Privacidade (ameaça D8):** turnos de comando e mensagens do fluxo não são gravados no histórico de conversas nem em log técnico; a auditoria não guarda o texto livre e usa telefone mascarado.

### 10. PDF "Detalhes do pedido"

- O tipo interno `TelaVermelha` continua no código. A política (`packages/pdf-reports/src/politica.ts:19`) passa de "sempre" para "quando pedido", e o pedido é o comando `DETALHES <código>`, respondido só no privado, só para responsável, nunca em grupo e nunca sem pedido (ameaça D7).
- Nome do arquivo que a pessoa vê: `Max_DetalhesDoPedido_{Organizacao}_{AAAAMMDD}_v{n}.pdf` (hoje sairia `Max_TelaVermelha_...`, `packages/pdf-reports/src/nomeDoArquivo.ts`). Faixa do cabeçalho `PEDIDO DE LIBERAÇÃO · NADA FOI FEITO`, os 8 blocos do Design §6, sem link e sem "abra o painel".
- O arquivo vai como documento no próprio chat. O endereço interno usado pelo canal (`mediaUrl`) é de curta duração e nunca aparece para a pessoa.
- O gerador é a `SAA-76`; o envio como documento é a `SAA-130`.

### 11. Admin interno

- A fila de pedidos do Admin (`SAA-119`) é só leitura e só para a equipe Máxima (operador obrigatório, `SAA-95a`): pedidos abertos, sem responsável, sem número e exceções. A única ação é **reenviar aviso** depois de corrigir cadastro.
- A rota `POST .../telas-vermelhas/:id/decidir` (`app.ts:657`) e a aprovação em `apps/admin-web/src/app/telas-vermelhas/page.tsx` ficam desligadas em produção quando a `SAA-116` entrar no ar e depois são removidas. Pedido de agente de teste também passa a ser decidido no WhatsApp pela equipe Máxima.

### 12. Auditoria

- Eventos `liberacao.*`: `aviso_enviado`, `comando_recebido`, `comando_recusado` (com motivo), `confirmacao_pedida`, `liberada`, `negada`, `motivo_recebido`, `lembrete`, `subida`, `expirada`, `substituida` e `execucao` (com resultado).
- Cada evento leva Organização, pedido, código, `usuarioId` e telefone mascarado. Nunca leva segredo, texto livre nem o texto da conversa; a auditoria é append-only.

### 13. Dados (mudança só aditiva)

- `telas_vermelhas` ganha `codigo`, `payload_hash`, `valor_centavos`, `solicitante_usuario_id`, `origem` (`privado | grupo | rotina`), `auditor_divergiu`, `responsaveis` (jsonb), `expira_em`, `lembrete_em`, `subida_em`, `executada_em`, `resultado_execucao` e `substituida_por`; o status ganha `substituida`. Índice único parcial de `codigo` entre todos os pedidos abertos e verificação de não reuso na mesma Organização em 30 dias. Trigger de decisão definitiva estendido a `substituida` e `expirada`; RLS FORCE nas tabelas novas; auditoria append-only.
- Tabela nova `liberacao_esperas`: pedido, usuário, tipo (`confirmar | motivo`), `criada_em`, `expira_em` e `resolvida_em`; no máximo uma espera aberta por pedido, pessoa e tipo.
- `usuarios` ganha os campos de verificação de posse e quarentena (aditivos) e a migration de canonicalização do telefone (9º dígito na escrita, sem variantes duplicadas).
- Regras por Organização ficam na Ficha, chave reservada `liberacao` (validada por Zod): responsáveis por tipo, segunda pessoa, limite da dupla e prazos. **A ferramenta do agente `registrar_na_ficha` (`apps/mastra-server/src/metodologia/tools.ts:245`) não grava essa chave** (trava no servidor, como no ADR-0017); só o Admin grava, com operador auditado, dupla aprovação para responsáveis e limite, auditoria `ficha.liberacao` e invalidação de esperas e pedidos abertos.
- Nada é renomeado. No código novo, `PedidoLiberacao` é um apelido de `TelaVermelhaRecord`.
- A migration é aditiva e segue o Portão 2 com checagem dupla (QA com banco/E2E no SHA + revisão de segurança do Revisor). Envio real a pessoas continua exigindo OK do dono; migration destrutiva nunca entra aqui.

### 14. Pré-requisitos para construir

- Já na `main`: `SAA-96` (assinatura obrigatória do webhook, #20), `SAA-95a` (operador obrigatório no Admin, #21) e `SAA-94` (CI com Postgres 16, #19).
- Faltam: `SAA-97` (trava atômica do agendador) e o ADR-0020 (Porteiro de Envio, PR #24) aceito.
- Publicados e obrigatórios: modelo de ameaças `SAA-121` (30 ameaças, critérios por fatia em §7) e plano de testes e ataque `SAA-120` (123 casos). Cada PR de `SAA-115..118` cita seus critérios obrigatórios e anexa o caso do QA verde.
- Construção (SAA-115..118 e demais risco alto) só começa com o OK do dono trazido pelo Boss (D18). Envio real para pessoas continua exigindo OK do dono.

### 15. Fatias de construção (PR de até ~250 linhas)

| Fatia | Conteúdo | Depende de |
| :--- | :--- | :--- |
| `SAA-115a1` | Identidade canônica e LID: canonicalização E.164 com 9º dígito na escrita (migration aditiva), proibição de variantes duplicadas, lookup casa um único usuário, `@lid` nunca vira telefone e `pushName` nunca autoriza | este ADR; OK do dono |
| `SAA-115a2` | Posse e troca de número: verificação de posse, quarentena de 24 h, troca só via Admin com operador, dupla aprovação interna, motivo mascarado, aviso ao número antigo e invalidação de esperas/pedidos | `SAA-115a1` |
| `SAA-115a` | Base do Pedido de Liberação: chave `liberacao` na Ficha fora de `registrar_na_ficha`, gerador de código global + não reuso 30 dias, colunas novas, `liberacao_esperas`, trigger estendido e RLS FORCE (migration aditiva) | `SAA-115a1`; OK do dono |
| `SAA-115b` | Aviso pelo Porteiro (M01, M03, M04, M22), entrada na fila do Admin e troca dos textos que ainda falam "Tela Vermelha" para a pessoa (`runtime.ts:1874`, `hierarchy/identidades.ts`, `metodologia/nucleo.ts`, `hierarchy/default-training.ts`) | `SAA-115a`, `SAA-115a2`; `SAA-123a1` + `SAA-123a2` |
| `SAA-116a1` | Campos de procedência e recusa: `isForwarded`, `isEdited`, citação, mídia/legenda e eco `fromMe` em `InboundChannelMessage` e nos 3 drivers (WAHA, Evolution, memória) | `SAA-115a` |
| `SAA-116a` | Leitor determinístico e validações (M19, M20, M21, M24, M25), com dedup ≥ 30 dias e janela de frescor de 15 min | `SAA-115a1`, `SAA-115a2`, `SAA-116a1` |
| `SAA-116b1` | `LIBERA`, `SIM`, `NÃO`, `NEGA` e motivo, revalidação no SIM, retomada e cancelamento do workflow, `substituida` | `SAA-116a` |
| `SAA-116b2` | Execução atômica: `payloadHash` obrigatório, consumo/execução no banco, claim antes do executor, `resultado_execucao` com `incerto` sem retry | `SAA-116b1` |
| `SAA-116c` | `DETALHES` com o PDF | `SAA-116a`, `SAA-76`, `SAA-130` |
| `SAA-117`, `SAA-118`, `SAA-119` | Prazos, dupla liberação e fila do Admin (já pequenas; critérios do modelo de ameaças) | `SAA-115a`, `SAA-116a`/`SAA-116b1` |

## Termos

O `GLOSSARY.md` recebe estes termos pela `SAA-166` (PR #22).

- **Pedido de Liberação:** trava humana de uma ação, decidida no privado do WhatsApp por quem tem permissão. Nome interno legado: Tela Vermelha.
- **Código do pedido:** 4 caracteres que identificam o pedido nas respostas (`LIBERA K7Q2`).
- **Responsável:** pessoa que recebe e pode decidir o pedido, pelo tipo de trava e pela Ficha.
- **Dupla liberação:** duas pessoas diferentes precisam liberar (acima do limite da Organização ou B2B).
- **Espera de confirmação:** os 10 min entre `LIBERA` e `SIM`.
- **Detalhes do pedido:** PDF enviado quando o responsável pede `DETALHES <código>`.
- **Fila de pedidos:** lista só de leitura do Admin para a equipe Máxima acompanhar e cobrar.

## Alternativas consideradas e descartadas

| Alternativa | Motivo da rejeição |
| :--- | :--- |
| Página ou link para o cliente aprovar | Contra a regra do dono (D1 e D4). |
| Aceitar "sim" ou resposta citada sem código | Ambíguo com mais de um pedido aberto; fácil liberar sem querer. |
| Deixar o modelo de IA interpretar a resposta | Texto livre abre porta para injeção de instrução e erro de leitura; liberar precisa ser determinístico. |
| Botões do WhatsApp como único caminho | O canal atual não tem botões e botão se toca sem querer. Fica como melhoria, nunca no lugar do `SIM`. |
| PIN ou senha por pessoa | Mais atrito no campo; reavaliar no `SAA-121` se o número de telefone se mostrar fraco. |
| Renomear a tabela `telas_vermelhas` | Migration destrutiva sem ganho para o cliente; o nome interno não aparece para ninguém. |
| Contar só horas dentro do horário permitido | O pedido poderia ficar dias aberto; o Design preferiu 12 h corridas. |

## Consequências

**Positivas**

- O cliente resolve travas sem sair do WhatsApp, e elas deixam de ficar paradas.
- A liberação continua determinística, auditada, de uso único e presa ao conteúdo.
- O Admin vira só acompanhamento, como o dono decidiu (D2).

**Negativas**

- O número de telefone vira fator de identidade. Mitigações: só privado, só número cadastrado de usuário ativo, nível conferido na hora, 2 passos, código, resposta neutra, alerta de tentativas e auditoria. Troca de chip e número clonado ficam para o `SAA-121`.
- Mais estado para cuidar (esperas, relógios, substituição) e uma migration aditiva em área de risco alto.
- Enquanto a rota de decisão do Admin existir há dois caminhos; ela some quando a `SAA-116` entrar no ar.
