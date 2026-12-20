# ADR-0020: Porteiro de Envio único para toda mensagem ativa

- **Status:** Proposta (vira Aceita no merge; risco médio)
- **Data:** 2026-12-20
- **Autor:** Tech Lead Máxima
- **Issue Linear:** `SAA-122` (mãe `SAA-103`)
- **Spec de referência:** `max-prd-02-whatsapp-100-e-melhorias.md` (P4, P8 e §5.2)
- **Decisões do dono:** `2026-12-20-max-100-whatsapp-admin-interno.md` (D8, D12 e D13)
- **Relação com outros ADRs:** o ADR-0019 (Pedido de Liberação, **proposto no PR #23**) é o principal consumidor e depende deste; mantém o ritmo anti-bloqueio do canal (ADR-0005 e ADR-0013) e o RBAC do ADR-0007. Este ADR depende do merge do ADR-0019 (#23) ou entra junto com ele; se o #23 mudar nomes de campos ou regras citados aqui, este ADR é ajustado antes do merge.

## Contexto

Regra do produto (P8 e D8): toda **mensagem ativa** do Max, isto é, a que ele manda sem ser a resposta imediata a quem acabou de falar com ele, passa por um porteiro único que confere permissão, horário e preferência da pessoa e registra auditoria. O dono quer o Max bem proativo (D12) e decidiu que **não existe cota fixa por papel** (P4 e D13): o volume é medido, "parar" e silêncio viram alerta e liberação nunca é barrada.

Hoje cada origem chama o canal direto, sem regra comum:

| Origem | Onde envia hoje | Classe neste ADR |
| :--- | :--- | :--- |
| Resposta à conversa | `apps/mastra-server/src/runtime.ts:907` (driver direto) e `:920` | fora do porteiro (§7) |
| Follow-up combinado | `runtime.ts:693-697` e `apps/mastra-server/src/scheduler/cron-dispatcher.ts:345` | `follow_up` |
| Cobrança Ativa | `runtime.ts:2082` e `apps/mastra-server/src/metodologia/cobranca.ts:202` | `cobranca` |
| Rotinas agendadas | `runtime.ts:2132` | `rotina` |
| Pedidos de Agente (fazenda para a equipe Máxima) | `apps/mastra-server/src/agents/pedidos-agente.ts:263` (injeção de `deps.send` em `app.ts:727`) | `aviso_sistema` |
| Admin: responder conversa | `apps/mastra-server/src/admin/product-routes.ts:934` | `operador_manual` |
| Admin: testar envio | `product-routes.ts:814` | `operador_manual` |
| Admin: apresentar o Max no grupo do kit | `apps/mastra-server/src/whatsapp/admin.ts:560` | `operador_manual` |
| Pedido de Liberação (novo) | ADR-0019 (PR #23) | `liberacao` e `liberacao_relogio` |

O adaptador do WhatsApp já tem fila por sessão e ritmo anti-bloqueio (`packages/channel-whatsapp/src/adapter.ts:407-441`). Isso protege o número, mas o adaptador não sabe quem é a pessoa, o papel, o horário da Organização nem se ela pediu para parar.

**Destinos das origens atuais (o que precisa virar id cadastrado):**

| Origem | Destino hoje | Como fica no porteiro |
| :--- | :--- | :--- |
| Cobrança Ativa | Responsável/superior do organograma só com telefone (`cobranca.ts:89-116,230-241`), sem `usuarioId` garantido | `pessoa` com `usuarioId` resolvido pelo organograma/telefone canônico na `SAA-123c`; sem usuário ativo, bloqueia (`destino_invalido`) e abre exceção no Admin, em vez de mandar a número solto |
| Pedidos de Agente | Telefone ou fallback `pedido.chatId` sem telefone (`pedidos-agente.ts:250-263`) | `pessoa` pelo `solicitanteUsuarioId`/telefone canônico, ou `grupo` cadastrado pelo `chatId`; sem cadastro, bloqueia (`destino_invalido`) e abre exceção (`SAA-123c`) |
| Admin: responder conversa | `sessionName`/`chatId`; `whatsapp_conversas.usuario_id` e `grupo_id` são anuláveis (`packages/governance-db/src/schema.ts:925-929`; `product-routes.ts:924-938`) | `conversa` (`conversaId`), só `operador_manual`: o porteiro resolve o destino a partir da conversa da própria Organização |
| Admin: testar envio | Telefone/chat livre (`product-routes.ts:807-814`; `packages/shared-types/src/admin.ts:162-165`) | `teste` (`sessionName`+`chatId`), só `operador_manual` e origem `admin:whatsapp-teste` |
| Admin: kit no grupo | `whatsapp/admin.ts:560` | `grupo` com `grupoId` cadastrado |
| Rotinas e follow-up | Já têm pessoa/grupo | `pessoa`/`grupo` como hoje |

## Decisão

### 1. Um módulo, uma porta

- Novo módulo `apps/mastra-server/src/porteiro/` com uma função pura `decidirEnvio(pedido, contexto, agora)` (testável sem banco) e uma função com efeito `porteiro.enviar(pedido)` que decide, registra e entrega ao canal.
- Toda mensagem ativa passa por `porteiro.enviar`. Um **teste de arquitetura** falha se aparecer chamada de envio fora da lista permitida: `sendMessage(`, o alias `enqueueOutbound(` (`packages/channel-whatsapp/src/adapter.ts:440-442`) e futuros `sendDocument(`/`sendMedia(` fora do próprio porteiro, do adaptador/drivers do canal, do caminho de resposta imediata e dos testes. A isenção em `runtime.ts` é **por função** (`deliver`, `runtime.ts:876-929`), nunca do arquivo inteiro (ele tem envios ativos em `:697`, `:2082` e `:2132`).

### 2. Contrato

```ts
type ClasseDeEnvio =
  | "liberacao"          // aviso e respostas do Pedido de Liberação (ADR-0019; só privado)
  | "liberacao_relogio"  // lembrete, subida e expiração do pedido (só privado)
  | "operador_manual"    // equipe Máxima escrevendo pelo Admin
  | "aviso_sistema"      // avisos do produto (ex.: Pedidos de Agente)
  | "cobranca"           // Cobrança Ativa
  | "follow_up"          // retorno combinado numa conversa
  | "rotina";            // rotinas agendadas e resumo do dia

type Destino =
  | { tipo: "pessoa"; usuarioId: string }
  | { tipo: "grupo"; grupoId: string }
  | { tipo: "conversa"; conversaId: string }  // só operador_manual (Admin responder)
  | { tipo: "teste"; sessionName: string; chatId: string }; // só operador_manual (Admin testar envio)

interface PedidoDeEnvio {
  organizationId: string;
  classe: ClasseDeEnvio;
  destino: Destino;
  conteudo: { texto: string; mediaUrl?: string }; // mesmo anexo do canal
  sensivel: boolean;          // conteúdo que nunca pode ir para grupo
  nivelMinimo: number;        // nível que o destino pessoa precisa ter para ver o conteúdo
  valorReais?: number;        // ordena agrupamentos por R$
  chaveIdempotencia: string;  // mesma chave = mesmo envio
  origem: string;             // ex.: "rotina:<id>", "cobranca:<planoId>"
  correlationId: string;
}

type DecisaoDoPorteiro =
  | { tipo: "enviar" }
  | { tipo: "adiar"; ate: Date; motivo: "fora_do_horario" | "preferencia_pessoa" }
  | { tipo: "bloquear"; motivo: MotivoBloqueio }
  | { tipo: "duplicado"; decisaoOriginalId: string };

type MotivoBloqueio =
  | "destino_invalido" | "destino_inativo" | "sem_permissao" | "sensivel_em_grupo"
  | "pessoa_pediu_parar" | "pessoa_pausou" | "freio_anti_defeito" | "conteudo_invalido";
```

- O destino normal é sempre um **id** (pessoa ou grupo cadastrado). O porteiro descobre a sessão e o chat; quem chama nunca passa telefone solto. As duas exceções são explícitas e só valem para `operador_manual`: `conversa` (Admin responder) e `teste` (Admin testar envio); Zod e a checagem de runtime recusam esses destinos em qualquer outra classe.
- O anexo usa o mesmo campo do canal (`mediaUrl`, `packages/shared-types/src/channel.ts:67`).
- O porteiro **nunca reescreve o texto**. Quem chama recebe a decisão e decide o próximo passo (ex.: a Cobrança sobe para o superior cadastrado em caso de bloqueio do responsável, com nova chave).
- A "necessidade de liberação humana" (objetivo da SAA-122, D8) se esgota na classe `liberacao` e no fluxo do ADR-0019; não é um critério separado deste porteiro.

### 3. Ordem das checagens

Para na primeira que decidir.

1. **Validação:** Zod do pedido (incluindo `destino` compatível com a classe). Texto vazio ou acima do limite do canal: `bloquear` (`conteudo_invalido`).
2. **Idempotência:** mesma Organização e mesma `chaveIdempotencia` com decisão **final** (`enviar` ou `bloquear`) já registrada: `duplicado`, sem novo envio. Um registro `adiar` **não** é final: a reavaliação atualiza a mesma linha e não devolve `duplicado`.
3. **Destino e permissão:**
   - `pessoa`: usuário ativo da Organização (ou da Máxima com Carteira sobre ela), com número cadastrado e nível igual ou maior que `nivelMinimo`. O nível é o efetivo do código atual (`resolverNivelEfetivoCom`, `packages/governance-db/src/repository.ts:804-821`: maior nível entre os papéis; Carteira quando operador interno age sobre Organização cliente). O escopo por Unidade/Centro de Custo do GLOSSARY:28/ADR-0007:3 ainda não é aplicado pelo código e fica registrado como lacuna do RBAC, não deste porteiro.
   - `grupo`: grupo cadastrado e ativo da Organização; `nivelMinimo` não se aplica a grupo (não há nível de pessoa; ver ADR-0015:17). **Conteúdo `sensivel` nunca vai para grupo** (`sensivel_em_grupo`).
   - **Pedido de Liberação nunca vai para grupo:** `liberacao` e `liberacao_relogio` com destino `grupo` são bloqueadas por regra de classe (`sensivel_em_grupo`), independentemente da flag `sensivel` (ADR-0019 §1: "Nada é decidido em grupo").
   - `conversa`: só `operador_manual`, conversa existente da mesma Organização; resolve `usuario_id`/`grupo_id` quando houver.
   - `teste`: só `operador_manual` com origem `admin:whatsapp-teste`, sessão ativa da Organização.
   - Se falhar: `bloquear` com `destino_invalido` (não cadastrado/ausente), `destino_inativo` (inativo) ou `sem_permissao` (nível insuficiente).
4. **Preferência da pessoa** (`SAA-125`): "parar" bloqueia (`pessoa_pediu_parar`); "pausar" bloqueia por 7 dias (`pessoa_pausou`); "só à tarde" adia (`preferencia_pessoa`). Não vale para `liberacao`, `liberacao_relogio` e `operador_manual`.
5. **Horário permitido** da Organização: padrão das 07:00 às 19:00 no fuso da Organização (padrão `America/Sao_Paulo`), configurável. Fora dele: `adiar` (`fora_do_horario`) para a próxima abertura. Não vale para `liberacao` e `operador_manual`.
6. **Freio anti-defeito:** a mesma origem mandando mais de 10 mensagens ativas para o **mesmo destino (pessoa ou grupo)** em 1 hora indica rotina com defeito. Bloqueia aquela origem para aquele destino até a hora seguinte (`freio_anti_defeito`) e abre exceção no Admin. **Não é cota de produto** (D13) e não vale para `liberacao`, `liberacao_relogio` nem `operador_manual` (um operador humano não é rotina defeituosa; o volume dele continua medido e alertado).
7. **Fila com prioridade:** `liberacao`, `liberacao_relogio` (relógio do pedido antes do manual para não atrasar lembrete, subida ou expiração; ADR-0019 §8-9), `operador_manual`, `aviso_sistema`, `cobranca`, `follow_up` e por último `rotina`. O ritmo anti-bloqueio do adaptador continua valendo depois do porteiro (`adapter.ts:426-428`).
8. **Auditoria** de toda decisão, inclusive `enviar`, no evento `porteiro.decisao`: Organização, classe, id do destino (nunca o telefone), `modo` (`registrar`/`aplicar`), `decisao_calculada`, `decisao_efetiva`/`enviado`, motivo, chave, origem, `correlationId`, hash e tamanho do texto. O texto não vai para a auditoria.

### 4. Efeito mínimo de cada decisão e recusa

| Decisão / motivo | Efeito | Quem é avisado | Admin / fila | Nova tentativa |
| :--- | :--- | :--- | :--- | :--- |
| `enviar` | Entrega ao canal na prioridade do §3.7 | Destino | Sem exceção; entra na fila do adaptador | Não é reenviado (idempotência) |
| `destino_invalido` | Não envia | Retorno a quem chamou | Exceção no Admin quando a origem é automática (`rotina`, `cobranca`, `aviso_sistema`, `follow_up`); `operador_manual` recebe o motivo na tela | Não automática; só com nova chave depois de corrigir o cadastro |
| `destino_inativo` | Não envia | Retorno a quem chamou | Exceção no Admin (origem automática) ou motivo na tela (`operador_manual`) | Só com nova chave depois de reativar o cadastro |
| `sem_permissao` | Não envia | Retorno a quem chamou | Exceção no Admin (origem automática) ou motivo na tela | Não automática; a Cobrança pode tentar o superior cadastrado com nova chave |
| `sensivel_em_grupo` | Não envia | Retorno a quem chamou | Exceção no Admin (origem automática) ou motivo na tela | Não automática; só com nova chave e conteúdo/destino corrigidos |
| `pessoa_pediu_parar` | Não envia e não guarda conteúdo | Retorno a quem chamou; a pessoa não é incomodada | Sem exceção; conta na métrica de "parar" | Não enquanto o "parar" valer. A Cobrança pode subir ao superior cadastrado com nova chave |
| `pessoa_pausou` | Não envia e não guarda conteúdo | Retorno a quem chamou | Sem exceção; conta na métrica de "pausar" | Só depois de `pausado_ate`, com nova chave. A Cobrança pode subir ao superior cadastrado |
| `freio_anti_defeito` | Não envia; bloqueia origem→destino até a hora seguinte | Retorno a quem chamou | Exceção no Admin (pico de bloqueio / defeito) | Só depois da janela, com nova chave; a mesma chave continua bloqueada |
| `conteudo_invalido` | Não envia e descarta | Retorno a quem chamou (erro de contrato) | Sem exceção no Admin (é defeito de quem chamou) | Não automática; só com nova chave e conteúdo corrigido |
| `adiar` (`fora_do_horario` ou `preferencia_pessoa`) | Guarda em `envios_porteiro` com `conteudo` e `adiado_ate`; reavalia na abertura | Ninguém agora | Fila de adiados; sem exceção | Reavaliação na abertura; se voltar `bloquear`, descarta conteúdo e segue a linha do motivo; se `enviar`, limpa `conteudo` |
| `duplicado` | Não envia | Retorno com `decisaoOriginalId` | Sem exceção | Não |
| `liberacao` / `liberacao_relogio` | Envia (nunca bloqueadas por volume, "parar" ou "pausar"; respeitam horário e só privado) | Destino | Auditoria normal | Idempotência normal |

- Em `operador_manual`, o Admin mostra o motivo do bloqueio na própria tela; não abre exceção duplicada.
- Adiado que não puder sair em **7 dias** (ex.: pessoa pausou por mais tempo ou o horário nunca abre) tem o `conteudo` descartado e a linha fechada como `conteudo_invalido`/expirada, sem nova tentativa.

### 5. Adiados e agrupamento

- Mensagens adiadas ficam guardadas e são **avaliadas de novo** na hora de sair (a pessoa pode ter pedido "parar" no meio tempo). A reavaliação usa a **mesma linha e a mesma chave**; só decisão final (`enviar`/`bloquear`) fecha a chave para idempotência.
- Na abertura, adiados da mesma pessoa saem juntos numa mensagem, ordenados por R$: até 3 itens e "e mais N" (textos da `SAA-126`).
- Pedido de Liberação nunca entra em agrupamento.
- O "resumo do dia" (`SAA-124`) é uma `rotina` como outra qualquer.
- A saída dos adiados na abertura (`SAA-123e`) depende do agrupamento por R$ da `SAA-124`; se a `SAA-124` não estiver pronta, a `SAA-123e` inclui o agrupamento mínimo por R$ para não atrasar a reavaliação.

### 6. Medição e alertas, sem cota fixa

- Conta por dia: mensagens ativas por pessoa, papel e classe; pedidos de "parar" e "pausar"; e **silêncio** (pessoa que recebeu 5 ou mais mensagens ativas em 7 dias sem responder nenhuma).
- Silêncio e "parar" viram alerta na lista de exceções do Admin (`SAA-148`).
- Se **mais de 10% das pessoas do piloto** pedirem "parar" **ou silenciarem o Max** numa semana, o Boss leva ao dono a volta de um limite (decisão do dono; PRD §7 e §10).

### 7. Registrar antes de aplicar

- O porteiro nasce em modo `registrar` (`SAA-123a2`): calcula e audita a decisão (`modo=registrar`, mais `decisao_calculada` e `enviado`), mas envia como hoje. Assim medimos o que ele bloquearia sem calar ninguém.
- No modo `registrar`, decisões `adiar` e `duplicado` são gravadas **só como simulação** (sem `conteudo` e sem entrada na fila de adiados); não podem disparar quando o modo `aplicar` ligar.
- Depois cada checagem passa para o modo `aplicar`, por Organização, com QA. O modo fica na Ficha (chave `envio`).
- Um pico de bloqueios (mais que o dobro da média da semana numa Organização) abre exceção no Admin.

### 8. O que fica fora do porteiro

- A resposta imediata a quem acabou de falar com o Max, no mesmo chat (`runtime.ts:907` e `:920`, função `deliver` em `runtime.ts:876-929`).
- Mensagem do agente **para outra pessoa** no meio de uma conversa (ex.: avisar o gerente) é ativa e passa pelo porteiro.

### 9. Dados (mudança só aditiva)

- Tabela `envios_porteiro`: id, `organization_id`, `chave_idempotencia`, classe, `destino_tipo`, `destino_id`, `modo` (`registrar`/`aplicar`), `decisao`, motivo, `adiado_ate`, `enviado_em`, origem, `correlation_id`, `texto_hash`, `texto_tamanho`, `conteudo` (texto + `mediaUrl`) e `simulado`. Unicidade por `(organization_id, chave_idempotencia)`; a reavaliação de `adiar` atualiza a mesma linha (não cria chave duplicada). Índices liderados por `organization_id`.
- `conteudo` existe só enquanto a linha está adiada em modo `aplicar` e é apagado quando ela sai, é bloqueada ou expira em 7 dias; linhas de `registrar` e decisões finais nunca guardam `conteudo`.
- Tabela `preferencias_envio`: `usuario_id`, `organization_id`, `parado_em`, `pausado_ate`, `so_tarde` e `atualizado_em`; unicidade por `(organization_id, usuario_id)`; índices liderados por `organization_id`.
- **RLS nas duas tabelas novas:** `ENABLE` e `FORCE ROW LEVEL SECURITY`, policy `tenant_isolation` por `organization_id`, `GRANT` para `maxima_app` (e `REVOKE ALL` de `anon`/`authenticated`), como no ADR-0002, no ADR-0004 e no ADR-0019:169, com teste de governança no padrão de `governance-db.test.ts:994-1014`.
- Horário e modo por Organização ficam na Ficha, chave reservada `envio` (Zod). O agente não grava essa chave (`registrar_na_ficha` bloqueado, como no ADR-0019); só o Admin grava, com auditoria `ficha.envio`.
- Retenção: sem regra nova de prazos agora (LGPD adiada pelo dono, D14); a tabela não guarda texto depois do envio, do bloqueio ou da expiração do adiado.
- A migration é aditiva e segue o Portão 2 com checagem dupla (CI verde no SHA + QA com banco/E2E + revisão de segurança do Revisor); envio real a pessoas continua exigindo OK do dono.

### 10. Plano de migração (PR de até ~250 linhas)

| Fatia | O que muda | Comportamento |
| :--- | :--- | :--- |
| `SAA-123a1` | Módulo, contrato (Zod) e `decidirEnvio` como função pura, com um teste para cada checagem do §3 e cada linha do §4 | sem banco; nada muda para a pessoa |
| `SAA-123a2` | Tabelas do §9 com RLS FORCE, chave `envio` na Ficha, `porteiro.enviar`, auditoria e teste de arquitetura com lista temporária das origens antigas | modo `registrar`; nada muda para a pessoa |
| `SAA-123b` | Rotinas e follow-up passam pelo porteiro | modo `registrar` |
| `SAA-123c` | Cobrança Ativa e Pedidos de Agente passam pelo porteiro, resolvendo o destino em `usuarioId`/`grupoId` cadastrado (§Contexto) | modo `registrar` |
| `SAA-123d` | Admin (responder, testar envio, kit no grupo) como `operador_manual`, com destinos `conversa`/`teste`/`grupo`; a lista temporária fica vazia | modo `registrar` |
| `SAA-123e` | Modo `aplicar` por Organização e saída dos adiados na abertura, avaliados de novo (§5) | `aplicar` com QA, uma Organização por vez |
| `SAA-124` | Medição, alertas e agrupamento por R$ | depois da `SAA-123a2` |
| `SAA-125` | Comandos "parar", "pausar" e "só à tarde", com confirmação | depois da `SAA-123a2` |
| `SAA-115b` | Pedido de Liberação já nasce no porteiro | depois da `SAA-123a2` |

`SAA-123a`, citada no ADR-0019, é o par `SAA-123a1` e `SAA-123a2`: dividida em dois PRs para caber em ~250 linhas. A `SAA-97` (trava atômica do agendador) entra antes da `SAA-123b` e da `SAA-123e`, para que um envio adiado não saia duas vezes.

## Alternativas consideradas e descartadas

| Alternativa | Motivo da rejeição |
| :--- | :--- |
| Cota fixa por papel (ex.: dono 3, gerente 5, vaqueiro 2 por dia) | O dono decidiu sem limite fixo (P4 e D13); o volume é medido e vira alerta. |
| Regras dentro de cada rotina | Repete código, esquece casos e não tem auditoria única. |
| Porteiro dentro do adaptador do WhatsApp | O adaptador não conhece pessoa, papel, nível nem Ficha; mistura canal com regra de negócio. |
| Aceitar telefone solto em qualquer classe | Fura permissão, preferência e cadastro; só o teste do Admin tem destino livre, explícito e auditado. |
| Bloquear fora do horário em vez de adiar | Perde avisos úteis; adiar e agrupar respeita a pessoa sem perder informação. |
| Trocar todas as origens de uma vez | PR grande e risco de calar mensagens; o modo `registrar` mede antes. |

## Consequências

**Positivas**

- Um único lugar para permissão, horário, preferência e auditoria de tudo que o Max manda por conta própria.
- Pedido de Liberação nunca é barrado por volume nem por "parar", e nunca vai para grupo.
- Medida real de cansaço ("parar" e silêncio) sem cota inventada.
- Destino por id cadastrado elimina telefone solto e casa com RLS por Organização nas tabelas novas.

**Negativas**

- Um passo a mais e uma escrita no banco por envio.
- Texto guardado por pouco tempo enquanto a mensagem está adiada (até 7 dias, apagado ao sair/bloquear).
- Origens antigas que hoje mandam para telefone não cadastrado (Cobrança, fallback de Pedidos de Agente) vão bloquear e abrir exceção até o cadastro ser corrigido na `SAA-123c`.
- Migration aditiva com checagem dupla no Portão 2.
- Uma regra errada pode calar mensagens; mitigado pelo modo `registrar` e pelo alerta de pico de bloqueios.
