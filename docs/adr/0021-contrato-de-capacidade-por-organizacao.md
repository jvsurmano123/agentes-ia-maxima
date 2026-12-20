# ADR-0021: Contrato de capacidade por Organização

- **Status:** Proposta (vira Aceita no merge; risco médio no desenho. Construir conector ou tela de credencial de cliente é risco alto e espera OK do dono, D9)
- **Data:** 2026-12-20
- **Autor:** Tech Lead Máxima
- **Issue Linear:** `SAA-134` (mãe `SAA-105`)
- **Spec de referência:** `/var/lib/openbot/OpenBot/Shared/empresa/produto/specs/max-prd-02-whatsapp-100-e-melhorias.md` (§5.4, `SAA-133` a `SAA-137`)
- **Decisões do dono:** `/var/lib/openbot/OpenBot/Shared/empresa/cerebro/10-decisoes/2026-12-20-max-100-whatsapp-admin-interno.md` (D2, D9 e D11)
- **Relação com outros ADRs:** segue o ADR-0008 (sem banco de negócio, ferramenta primeiro), o ADR-0014 (Central de IA: conexões e teste) e o ADR-0018 (origem obrigatória em todo número).

## Contexto

O dono decidiu que a equipe Máxima conecta os sistemas de cada cliente (MCPs, plataformas, planilhas e Ficha) e o cliente só usa (D2). O piloto roda 44 POPs e cada um precisa de pelo menos 1 eval verde (D11). Para isso cada POP precisa saber, por Organização, **de onde vem cada dado** e o que fazer quando a fonte falha.

O que existe hoje:

- O catálogo de agentes declara `requiredExternalCapabilities` (`apps/mastra-server/src/hierarchy/catalog.ts:59`, ex.: `erp_caixa_leitura` e `open_finance_saldos` em `:101`), conferidas pelo validador de POP (`packages/sop-engine/src/validator.ts:218`).
- A Organização recebe **Concessões** em `concessoes_ferramenta` (`packages/governance-db/src/schema.ts:401`): tipo (`mcp_http`, `mcp_stdio`, `open_finance_pluggy`, `rest_api`, `ingestion_pipeline`, `deterministic`), modo (`leitura` ou `escrita_hitl`), `min_nivel_permissao`, `endpoint_url`, lista de texto `capabilities`, `config` (jsonb) e credencial cifrada (`encrypted_secret`, envelope `v1:`, `schema.ts:421` e `:438`).
- O agente monta as ferramentas em `resolveSpecialistTools` (`apps/mastra-server/src/agents/factory.ts:311`); sem concessão, a resposta é `FERRAMENTA_NAO_CONCEDIDA` (`packages/shared-types/src/tools.ts:34`).
- O Admin testa uma Concessão (`POST .../concessoes/:concessaoId/testar`, `apps/mastra-server/src/admin/product-routes.ts:1096`, com `probeConcessao` e guarda anti-SSRF em `apps/mastra-server/src/admin/probes.ts:205`), mas o resultado não fica guardado.
- O mapa da Central Máxima (`packages/tool-registry/src/mapa-capacidades-central-maxima.ts:84`, `SAA-43a`) já é um contrato completo para um caso: capacidade, ferramenta e motivos de falha.

Faltam: dizer qual ponto exato da fonte atende cada capacidade, que formato de resposta é aceito, se a fonte está viva, qual é a reserva, o texto padrão quando falta acesso e o registro do que mais falta (Radar). Além disso, vários nomes de capacidade carregam o fornecedor (ex.: `erp_faturamento_nf`, `catalog.ts:123`).

## Decisão

### 1. Vocabulário

- **Capacidade:** o dado ou a ação de que um POP precisa, com nome canônico do catálogo (ex.: `erp_caixa_leitura`). Nomes novos descrevem o dado, não o fornecedor. Nomes antigos continuam valendo; só ganham versão neutra quando aparecer um segundo fornecedor para a mesma capacidade.
- **Fonte:** uma Concessão (`concessoes_ferramenta`) da Organização.
- **Contrato de capacidade:** a ligação, por Organização, entre uma capacidade e o ponto exato da fonte que a atende.

### 2. Contrato

Validado por Zod em `packages/shared-types` e guardado na própria Concessão (`concessoes_ferramenta.config.contratos`), sem tabela nova:

```ts
interface ContratoDeCapacidade {
  capacidade: string;                 // chave canônica do catálogo
  operacao: "leitura" | "escrita";
  alvo:
    | { tipo: "mcp"; ferramenta: string }
    | { tipo: "rest"; metodo: "GET" | "POST"; caminho: string } // relativo a endpoint_url
    | { tipo: "deterministica"; toolKey: string };
  formatoResposta: string;            // id de um schema Zod versionado no código
  prioridade: "principal" | "reserva";
  frescorMaximoHoras?: number;        // dado mais velho que isso sai com aviso
}
```

- A lista `capabilities` da Concessão passa a ser derivada dos contratos (uma fonte só de verdade).
- `escrita` só existe em Concessão `escrita_hitl`, e ação irreversível sempre passa por Pedido de Liberação (ADR-0019). Agente de teste nunca escreve.
- Toda resposta é validada contra `formatoResposta`. Resposta fora do formato conta como **falha da fonte** e nunca vira número para o cliente.
- `caminho` nunca leva credencial nem parâmetro secreto.

### 3. Saúde da fonte

- Estado por capacidade: `ok`, `lenta`, `fora` ou `nao_testada`.
- **Teste ativo:** ao salvar, no botão "testar agora" e a cada 30 min (padrão, configurável) para Concessões ativas usadas por POPs ativos. Reaproveita `probeConcessao`, com a guarda anti-SSRF que já existe. Em MCP, passa a conferir também se cada `alvo.ferramenta` aparece na lista de ferramentas do servidor.
- **Teste passivo:** cada chamada real atualiza o estado.
- Guardado em `saude` (jsonb aditivo na Concessão), no mesmo padrão de último teste dos provedores de IA (`ultimo_teste_em`, `schema.ts:750`, ADR-0014). A migration é aditiva e segue o Portão 2 com checagem dupla (CI verde no SHA + QA com banco/E2E + revisão de segurança do Revisor).
- Alerta na lista de exceções do Admin (`SAA-148`), no máximo 1 por Concessão a cada 10 min.
- O teste periódico roda no agendador com a trava atômica da `SAA-97`.

### 4. Resolução na hora da chamada

1. Sem contrato para a capacidade: `sem_contrato`.
2. Pessoa sem nível para o dado: `sem_nivel` (mesmo código `NIVEL_INSUFICIENTE` de hoje).
3. Principal marcada `fora` há menos de 10 min: vai direto à reserva; senão tenta a principal.
4. Falha ou resposta fora do formato: tenta a reserva.
5. Nada respondeu: `fonte_fora`.
6. O resultado chega ao agente como fato com **origem e data** (ADR-0018). Os motivos do mapa da Central (`CAPACIDADE_DESCONHECIDA`, `NAO_CONCEDIDA`, `FONTE_INDISPONIVEL`, `ESCRITA_BLOQUEADA_NO_SANDBOX` e `ESCRITA_SEM_AUTORIZACAO`) passam a ser casos destes estados.

### 5. Textos fixos quando falta dado

Rascunho; a redação final é do Design.

| Situação | Texto | Efeito |
| :--- | :--- | :--- |
| `sem_contrato` | "Ainda não tenho acesso a {dado} desta Organização. Avisei a equipe Máxima." | registro no Radar |
| `fonte_fora` | "Não consegui ler {dado} em {fonte} agora (fora desde {hora}). Não vou chutar números. A equipe Máxima já foi avisada." | alerta no Admin e registro no Radar |
| `sem_nivel` | Texto de nível insuficiente | auditoria |
| Veio da reserva | Cita a fonte e a data do dado | nenhum |
| Dado velho (passou de `frescorMaximoHoras`) | Avisa a data do dado | nenhum |
| Escrita | Vira Pedido de Liberação (ADR-0019) | auditoria |

O modelo **não pode** preencher a falta com estimativa (ADR-0008).

### 6. Credenciais

- Só no cofre (`encrypted_secret`, AES-256-GCM, envelope `v1:`) e só de escrita: o Admin nunca mostra a credencial de volta. Renovação de OAuth acontece no servidor.
- Nunca vão segredo, token, URL com credencial ou dado pessoal para contrato, saúde, auditoria, Radar ou chat.

### 7. Kits de conexão (`SAA-135`)

- Molde versionado por tipo de sistema: contratos prontos, teste de contrato no CI com **dados de exemplo fictícios** e instruções de configuração.
- Primeiro kit: Central Máxima, a partir do mapa da `SAA-43a`.
- Aplicar um kit cria a Concessão com os contratos; a equipe Máxima só digita a credencial e clica em "testar agora".
- Arquivo ou planilha mandado pela pessoa no WhatsApp (`SAA-133`) não vira fonte contratada: é dado `informado_pessoa` e passa pela confirmação da `SAA-131`.

### 8. Radar do que falta (`SAA-137`)

- Cada `sem_contrato` e `fonte_fora` gera um registro: Organização, capacidade, POP, contagem e R$ em jogo quando houver. Nada do texto da conversa.
- Ranking por R$ e por número de Organizações, para a equipe Máxima decidir qual conexão fazer primeiro.

### 9. Admin (`SAA-136`)

- Por Organização: Concessões, contratos, saúde por capacidade, botão "testar agora" e campo de credencial só de escrita.

### 10. Fatias (PR de até ~250 linhas)

| Fatia | Conteúdo | Risco e dependência |
| :--- | :--- | :--- |
| `SAA-135a` | Schema Zod do contrato, derivação de `capabilities` e resolução com reserva | médio; sem migration; depois deste ADR |
| `SAA-135b` | Saúde (jsonb aditivo) e teste periódico | migration aditiva com checagem dupla no Portão 2; `SAA-97` |
| `SAA-135c` | Kit da Central Máxima | alto (conector de cliente): OK do dono (D9); `SAA-135a` |
| `SAA-136a` | Tela de Concessões e contratos no Admin | alto (credencial): OK do dono (D9); `SAA-135a` |
| `SAA-136b` | Saúde e "testar agora" na tela | alto (credencial): OK do dono (D9); `SAA-135b` |
| `SAA-137a` | Registro do Radar | médio; `SAA-135a` |
| `SAA-137b` | Ranking do Radar no Admin | médio; `SAA-137a` |

## Alternativas consideradas e descartadas

| Alternativa | Motivo da rejeição |
| :--- | :--- |
| Tabela nova só para contratos | Mais migration sem ganho agora; o contrato vive com a Concessão que ele usa. Reavaliar se passar de ~50 contratos por Organização. |
| Manter só a lista de texto `capabilities` | Não diz qual ferramenta nem o formato; o erro só aparece na conversa com o cliente. |
| Copiar os dados do cliente para um banco nosso | Contra o ADR-0008. |
| Deixar o modelo escolher a ferramenta e interpretar a resposta | Sem garantia de formato e com risco de número inventado. |
| Buscar o schema na fonte remota | A fonte passaria a controlar o nosso contrato; o schema fica no nosso código, versionado. |

## Consequências

**Positivas**

- Cada POP sabe de onde vem cada número e o que dizer quando ele falta.
- Falha de fonte aparece no Admin antes de o cliente reclamar.
- Kits reduzem o tempo de ligar uma Organização nova.
- O Radar mostra qual conexão vale mais a pena fazer primeiro.

**Negativas**

- Mais configuração por Organização (mitigada pelos kits).
- O teste periódico gera chamadas às fontes do cliente (a cada 30 min, só Concessões em uso).
- O schema de resposta precisa de manutenção quando a fonte muda.
