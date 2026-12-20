# ADR-0020: Porteiro de Envio único para toda mensagem ativa

- **Status:** Proposta (vira Aceita no merge; risco médio)
- **Data:** 2026-12-20
- **Autor:** Tech Lead Máxima
- **Issue Linear:** `SAA-122` (mãe `SAA-103`)
- **Spec de referência:** `/var/lib/openbot/OpenBot/Shared/empresa/produto/specs/max-prd-02-whatsapp-100-e-melhorias.md` (P4, P8 e §5.2)
- **Decisões do dono:** `/var/lib/openbot/OpenBot/Shared/empresa/cerebro/10-decisoes/2026-12-20-max-100-whatsapp-admin-interno.md` (D8, D12 e D13)
- **Relação com outros ADRs:** usado pelo ADR-0019 (Pedido de Liberação); mantém o ritmo anti-bloqueio do canal (ADR-0005 e ADR-0013).

## Contexto

Regra do produto (P8 e D8): toda **mensagem ativa** do Max, isto é, a que ele manda sem ser a resposta imediata a quem acabou de falar com ele, passa por um porteiro único que confere permissão, horário e preferência da pessoa e registra auditoria. O dono quer o Max bem proativo (D12) e decidiu que **não existe cota fixa por papel** (P4 e D13): o volume é medido, "parar" e silêncio viram alerta e liberação nunca é barrada.

Hoje cada origem chama o canal direto, sem regra comum:

| Origem | Onde envia hoje | Classe neste ADR |
| :--- | :--- | :--- |
| Resposta à conversa | `apps/mastra-server/src/runtime.ts:907` (driver direto) e `:920` | fora do porteiro (§7) |
| Follow-up combinado | `runtime.ts:693-697` e `apps/mastra-server/src/scheduler/cron-dispatcher.ts:345` | `follow_up` |
| Cobrança Ativa | `runtime.ts:2082` e `apps/mastra-server/src/metodologia/cobranca.ts:202` | `cobranca` |
| Rotinas agendadas | `runtime.ts:2132` | `rotina` |
| Pedidos de Agente (fazenda para a equipe Máxima) | `apps/mastra-server/src/app.ts:727` | `aviso_sistema` |
| Admin: responder conversa | `apps/mastra-server/src/admin/product-routes.ts:934` | `operador_manual` |
| Admin: testar envio | `product-routes.ts:814` | `operador_manual` |
| Admin: apresentar o Max no grupo do kit | `apps/mastra-server/src/whatsapp/admin.ts:560` | `operador_manual` |
| Pedido de Liberação (novo) | ADR-0019 | `liberacao` e `liberacao_relogio` |

O adaptador do WhatsApp já tem fila por sessão e ritmo anti-bloqueio (`packages/channel-whatsapp/src/adapter.ts:407-441`). Isso protege o número, mas o adaptador não sabe quem é a pessoa, o papel, o horário da Organização nem se ela pediu para parar.

## Decisão

### 1. Um módulo, uma porta

- Novo módulo `apps/mastra-server/src/porteiro/` com uma função pura `decidirEnvio(pedido, contexto, agora)` (testável sem banco) e uma função com efeito `porteiro.enviar(pedido)` que decide, registra e entrega ao canal.
- Toda mensagem ativa passa por `porteiro.enviar`. Um **teste de arquitetura** falha se aparecer chamada `sendMessage(` fora da lista permitida: o próprio porteiro, o adaptador e os drivers do canal, o caminho de resposta imediata e os testes.

### 2. Contrato

```ts
type ClasseDeEnvio =
  | "liberacao"          // aviso e respostas do Pedido de Liberação (ADR-0019)
  | "liberacao_relogio"  // lembrete, subida e expiração do pedido
  | "operador_manual"    // equipe Máxima escrevendo pelo Admin
  | "aviso_sistema"      // avisos do produto (ex.: Pedidos de Agente)
  | "cobranca"           // Cobrança Ativa
  | "follow_up"          // retorno combinado numa conversa
  | "rotina";            // rotinas agendadas e resumo do dia

interface PedidoDeEnvio {
  organizationId: string;
  classe: ClasseDeEnvio;
  destino: { tipo: "pessoa"; usuarioId: string } | { tipo: "grupo"; grupoId: string };
  conteudo: { texto: string; mediaUrl?: string }; // mesmo anexo do canal
  sensivel: boolean;          // conteúdo que nunca pode ir para grupo
  nivelMinimo: number;        // nível que o destino precisa ter para ver o conteúdo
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

- O destino é sempre um **id** (pessoa ou grupo cadastrado). O porteiro descobre a sessão e o chat; quem chama nunca passa telefone solto.
- O anexo usa o mesmo campo do canal (`mediaUrl`, `packages/shared-types/src/channel.ts:53`).
- O porteiro **nunca reescreve o texto**. Quem chama decide o que fazer com um bloqueio (ex.: a Cobrança sobe para o superior).

### 3. Ordem das checagens

Para na primeira que decidir.

1. **Validação:** Zod do pedido. Texto vazio ou acima do limite do canal: `bloquear` (`conteudo_invalido`).
2. **Idempotência:** mesma Organização e mesma `chaveIdempotencia` já decididas: `duplicado`, sem novo envio.
3. **Destino e permissão:** pessoa ativa da Organização (ou da Máxima com Carteira sobre ela), com número cadastrado e nível igual ou maior que `nivelMinimo`; grupo cadastrado e ativo da Organização; conteúdo `sensivel` nunca vai para grupo. Se falhar: `bloquear` com o motivo.
4. **Preferência da pessoa** (`SAA-125`): "parar" bloqueia (`pessoa_pediu_parar`); "pausar" bloqueia por 7 dias (`pessoa_pausou`); "só à tarde" adia. Não vale para `liberacao`, `liberacao_relogio` e `operador_manual`.
5. **Horário permitido** da Organização: padrão das 07:00 às 19:00 no fuso da Organização (padrão `America/Sao_Paulo`), configurável. Fora dele: `adiar` para a próxima abertura. Não vale para `liberacao` e `operador_manual`.
6. **Freio anti-defeito:** a mesma origem mandando mais de 10 mensagens ativas para a mesma pessoa em 1 hora indica rotina com defeito. Bloqueia aquela origem para aquela pessoa até a hora seguinte (`freio_anti_defeito`) e abre exceção no Admin. **Não é cota de produto** (D13) e não vale para `liberacao` e `liberacao_relogio`.
7. **Fila com prioridade:** `liberacao`, depois `operador_manual`, `liberacao_relogio`, `aviso_sistema`, `cobranca`, `follow_up` e por último `rotina`. O ritmo anti-bloqueio do adaptador continua valendo depois do porteiro (`adapter.ts:426-428`).
8. **Auditoria** de toda decisão, inclusive `enviar`, no evento `porteiro.decisao`: Organização, classe, id do destino (nunca o telefone), decisão, motivo, chave, origem, `correlationId`, hash e tamanho do texto. O texto não vai para a auditoria.

### 4. Adiados e agrupamento

- Mensagens adiadas ficam guardadas e são **avaliadas de novo** na hora de sair (a pessoa pode ter pedido "parar" no meio tempo).
- Na abertura, adiados da mesma pessoa saem juntos numa mensagem, ordenados por R$: até 3 itens e "e mais N" (textos da `SAA-126`).
- Pedido de Liberação nunca entra em agrupamento.
- O "resumo do dia" (`SAA-124`) é uma `rotina` como outra qualquer.

### 5. Medição e alertas, sem cota fixa

- Conta por dia: mensagens ativas por pessoa, papel e classe; pedidos de "parar" e "pausar"; e **silêncio** (pessoa que recebeu 5 ou mais mensagens ativas em 7 dias sem responder nenhuma).
- Silêncio e "parar" viram alerta na lista de exceções do Admin (`SAA-148`).
- Se mais de 10% das pessoas de uma Organização pedirem "parar" numa semana, o Boss leva ao dono a volta de um limite (PRD P4).

### 6. Registrar antes de aplicar

- O porteiro nasce em modo `registrar` (`SAA-123a`): calcula e audita a decisão, mas envia como hoje. Assim medimos o que ele bloquearia sem calar ninguém.
- Depois cada checagem passa para o modo `aplicar`, por Organização, com QA. O modo fica na Ficha (chave `envio`).
- Um pico de bloqueios (mais que o dobro da média da semana numa Organização) abre exceção no Admin.

### 7. O que fica fora do porteiro

- A resposta imediata a quem acabou de falar com o Max, no mesmo chat (`runtime.ts:907` e `:920`).
- Mensagem do agente **para outra pessoa** no meio de uma conversa (ex.: avisar o gerente) é ativa e passa pelo porteiro.

### 8. Dados (mudança só aditiva)

- Tabela `envios_porteiro`: id, `organization_id`, `chave_idempotencia` (única por Organização), classe, `destino_tipo`, `destino_id`, decisão, motivo, `adiado_ate`, `enviado_em`, origem, `correlation_id`, `texto_hash`, `texto_tamanho` e `conteudo`. O `conteudo` existe só enquanto a mensagem está adiada e é apagado quando ela sai ou é bloqueada.
- Tabela `preferencias_envio`: `usuario_id`, `organization_id`, `parado_em`, `pausado_ate`, `so_tarde` e `atualizado_em`.
- Horário e modo por Organização ficam na Ficha, chave reservada `envio` (Zod). O agente não grava essa chave (`registrar_na_ficha` bloqueado, como no ADR-0019); só o Admin grava, com auditoria `ficha.envio`.
- Retenção: sem regra nova agora (LGPD adiada pelo dono, D14); a tabela não guarda texto depois do envio.
- A migration é aditiva e segue o Portão 2 com checagem dupla (CI verde no SHA + QA com banco/E2E + revisão de segurança do Revisor); envio real a pessoas continua exigindo OK do dono.

### 9. Plano de migração (PR de até ~250 linhas)

| Fatia | O que muda | Comportamento |
| :--- | :--- | :--- |
| `SAA-123a1` | Módulo, contrato (Zod) e `decidirEnvio` como função pura, com um teste para cada checagem do §3 | sem banco; nada muda para a pessoa |
| `SAA-123a2` | Tabelas do §8, chave `envio` na Ficha, `porteiro.enviar`, auditoria e teste de arquitetura com lista temporária das origens antigas | modo `registrar`; nada muda para a pessoa |
| `SAA-123b` | Rotinas e follow-up passam pelo porteiro | modo `registrar` |
| `SAA-123c` | Cobrança Ativa e Pedidos de Agente | modo `registrar` |
| `SAA-123d` | Admin (responder, testar envio, kit no grupo) como `operador_manual`; a lista temporária fica vazia | modo `registrar` |
| `SAA-123e` | Modo `aplicar` por Organização e saída dos adiados na abertura, avaliados de novo (§4 e §6) | `aplicar` com QA, uma Organização por vez |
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
| Bloquear fora do horário em vez de adiar | Perde avisos úteis; adiar e agrupar respeita a pessoa sem perder informação. |
| Trocar todas as origens de uma vez | PR grande e risco de calar mensagens; o modo `registrar` mede antes. |

## Consequências

**Positivas**

- Um único lugar para permissão, horário, preferência e auditoria de tudo que o Max manda por conta própria.
- Pedido de Liberação nunca é barrado por volume nem por "parar".
- Medida real de cansaço ("parar" e silêncio) sem cota inventada.

**Negativas**

- Um passo a mais e uma escrita no banco por envio.
- Texto guardado por pouco tempo enquanto a mensagem está adiada.
- Migration aditiva com checagem dupla no Portão 2.
- Uma regra errada pode calar mensagens; mitigado pelo modo `registrar` e pelo alerta de pico de bloqueios.
