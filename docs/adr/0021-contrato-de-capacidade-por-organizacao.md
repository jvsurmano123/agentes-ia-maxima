# ADR-0021: Contrato de capacidade por Organização

- **Status:** Proposta (vira Aceita no merge; risco médio no desenho). Construir conector ou credencial é **risco alto** e segue o manual vigente: plano aprovado pelo Tech Lead + **checagem dupla no Portão 2** (CI verde no SHA + QA com banco/E2E rodados e verdes no SHA + revisão de segurança do Revisor no PR). **OK do dono só para migration destrutiva/exclusão de dados, envio real a pessoas e pagamentos.**
- **Data:** 2026-12-20
- **Autor:** Tech Lead Máxima
- **Issue Linear:** `SAA-134` (mãe `SAA-105`)
- **Spec de referência:** `max-prd-02-whatsapp-100-e-melhorias.md` (§5.4, `SAA-133` a `SAA-137`)
- **Decisões:** documento `2026-12-20-max-100-whatsapp-admin-interno.md` (D2 e D11 do dono; D9 é decisão Boss + time, não do dono)
- **Relação com outros ADRs:** segue o ADR-0008 (sem banco de negócio, ferramenta primeiro), o ADR-0014 (Central de IA: conexões e teste) e o ADR-0018 (origem obrigatória em todo número). Cita o ADR-0019 (Pedido de Liberação, **proposto no PR #23, ainda fora da `main`**): mergear o #23 antes do #25 ou revalidar a referência se ele mudar.
- **Glossário:** os termos novos ("Capacidade", "Fonte", "Contrato de capacidade" e "Radar") entram no `GLOSSARY.md` pela `SAA-166` (PR #22) ou na `SAA-135a`, sem confundir "Fonte" (Concessão da Organização) com "Ferramenta Externa".

## Contexto

O dono decidiu que a equipe Máxima conecta os sistemas de cada cliente (MCPs, plataformas, planilhas e Ficha) e o cliente só usa (D2). O piloto roda 44 POPs e cada um precisa de pelo menos 1 eval verde (D11). Para isso cada POP precisa saber, por Organização, **de onde vem cada dado** e o que fazer quando a fonte falha.

O que existe hoje:

- O catálogo de agentes declara `requiredExternalCapabilities` (`apps/mastra-server/src/hierarchy/catalog.ts:59`, ex.: `erp_caixa_leitura` e `open_finance_saldos` em `:101`), conferidas pelo validador de POP (`packages/sop-engine/src/validator.ts:218`).
- A Organização recebe **Concessões** em `concessoes_ferramenta` (`packages/governance-db/src/schema.ts:401`): tipo (`mcp_http`, `mcp_stdio`, `open_finance_pluggy`, `rest_api`, `ingestion_pipeline`, `deterministic`), modo (`leitura` ou `escrita_hitl`), `min_nivel_permissao`, `endpoint_url`, `capabilities` (array `jsonb` de strings, `schema.ts:418,435`), `config` (jsonb) e credencial cifrada (`encrypted_secret`, envelope `v1:`, `schema.ts:421` e `:438`).
- O agente monta as ferramentas em `resolveSpecialistTools` (`apps/mastra-server/src/agents/factory.ts:311`); sem concessão, a resposta é `FERRAMENTA_NAO_CONCEDIDA` (`packages/shared-types/src/tools.ts:34`).
- O Admin testa uma Concessão (`POST .../concessoes/:concessaoId/testar`, `apps/mastra-server/src/admin/product-routes.ts:1096`, com `probeConcessao` e guarda anti-SSRF em `apps/mastra-server/src/admin/probes.ts:205`). O **estado de saúde não é persistido** na Concessão; a rota grava auditoria `concessao.teste_conexao` com `ok`, `statusCode` e `latencyMs` (`product-routes.ts:1120-1132`).
- O mapa da Central Máxima (`packages/tool-registry/src/mapa-capacidades-central-maxima.ts:84`, `SAA-43a`) já é um contrato completo para um caso: capacidade, ferramenta e motivos de falha.

Faltam: dizer qual ponto exato da fonte atende cada capacidade, que formato de resposta é aceito, se a fonte está viva, qual é a reserva, o texto padrão quando falta acesso e o registro do que mais falta (Radar). Além disso, vários nomes de capacidade carregam o fornecedor (ex.: `erp_faturamento_nf`, `catalog.ts:123`).

## Decisão

### 1. Vocabulário

- **Capacidade:** o dado ou a ação de que um POP precisa, com nome canônico do catálogo (ex.: `erp_caixa_leitura`). Nomes novos descrevem o dado, não o fornecedor. Nomes antigos continuam valendo; só ganham versão neutra quando aparecer um segundo fornecedor para a mesma capacidade.
- **Fonte:** uma Concessão (`concessoes_ferramenta`) da Organização. Não é sinônimo de "Ferramenta Externa".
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
    | { tipo: "ingestion_pipeline"; pipeline: string }          // planilha/arquivo plugado via conector de ingestão
    | { tipo: "deterministica"; toolKey: string };
  formatoResposta: string;            // id de um schema Zod versionado no código
  prioridade: "principal" | "reserva";
  frescorMaximoHoras?: number;        // dado mais velho que isso sai com aviso
}
```

- **Planilha como fonte:** planilha plugada entra como `rest` na API da planilha (endpoint e credencial no cofre, caminho relativo) ou como `ingestion_pipeline` já existente. Planilha ou arquivo mandado pela pessoa no WhatsApp (`SAA-133`) **não** vira fonte contratada: é dado `informado_pessoa` e passa pela confirmação da `SAA-131` (§7).
- A lista `capabilities` da Concessão passa a ser derivada dos contratos (uma fonte só de verdade). **Concessões legadas sem `config.contratos`** continuam com a coluna `capabilities` atual até o backfill; a derivação só vale quando houver contratos, sem regressão silenciosa.
- `formatoResposta` desconhecido é **erro de configuração** (bloqueia a fatia que tentar usá-lo), nunca fallback silencioso.
- `escrita` só existe em Concessão `escrita_hitl`, e ação irreversível sempre passa por Pedido de Liberação (ADR-0019, proposto #23). Agente de teste nunca escreve: a `SAA-135a`/`SAA-135b` precisa ligar `ESCRITA_BLOQUEADA_NO_SANDBOX` a uma checagem de runtime no sandbox/dry-run (hoje ele só existe no mapa declarativo, `mapa-capacidades-central-maxima.ts:95-96`).
- Toda resposta é validada contra `formatoResposta`. Resposta fora do formato conta como **falha da fonte** e nunca vira número para o cliente.
- `caminho` REST é estritamente relativo: começa com `/`, sem esquema/host, sem `..` nem caracteres de controle (espelha `rest-generic.ts:382-389`), e nunca leva credencial nem parâmetro secreto.

### 3. Saúde da fonte

- Estado por capacidade: `ok`, `lenta`, `fora` ou `nao_testada`.
- **Teste ativo:** ao salvar, no botão "testar agora" e a cada 30 min (padrão, configurável) para Concessões ativas usadas por POPs ativos. Reaproveita `probeConcessao`, com a guarda anti-SSRF endurecida na `SAA-135b`: além do que já existe (`probes.ts:40-67`), bloquear loopback (`127.0.0.0/8`, `::1`), RFC1918 (`10/8`, `172.16/12`, `192.168/16`), ULA (`fc00::/7`) e CGNAT (`100.64/10`), e fixar o IP resolvido/revalidar a cada requisição (hoje o DNS é resolvido de novo no `fetch`, `probes.ts:239`). Em MCP, passa a conferir também se cada `alvo.ferramenta` aparece na lista de ferramentas do servidor.
- **Teste passivo:** cada chamada real atualiza o estado.
- Guardado em `saude` (**coluna jsonb nova e aditiva na Concessão**, não chave em `config`), no mesmo padrão de último teste dos provedores de IA (`ultimo_teste_em`, `schema.ts:750`, ADR-0014). A migration é aditiva e segue o Portão 2 com checagem dupla (CI verde no SHA + QA com banco/E2E + revisão de segurança do Revisor).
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

- "Cofre" aqui é o `encrypted_secret` de `concessoes_ferramenta` (`schema.ts:401,421`, envelope AES-256-GCM `v1:` gerado em `packages/governance-db/src/vault.ts:15,97`): o banco de governança guarda **só o envelope cifrado**, nunca o segredo em claro. Só de escrita: o Admin nunca mostra a credencial de volta. Renovação de OAuth acontece no servidor.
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

- Por Organização: Concessões, contratos, saúde por capacidade, botão "testar agora" e campo de credencial só de escrita. O Admin é só da equipe Máxima (D2); não existe tela de credencial para cliente.

### 10. Fatias (PR de até ~250 linhas)

| Fatia | Conteúdo | Risco e dependência |
| :--- | :--- | :--- |
| `SAA-135a` | Schema Zod do contrato, derivação de `capabilities` (com fallback legado), `caminho` REST relativo, checagem de runtime do sandbox e resolução com reserva | médio; sem migration; depois deste ADR |
| `SAA-135b` | Saúde (coluna jsonb aditiva) e teste periódico com guarda anti-SSRF endurecida e IP fixado | migration aditiva com checagem dupla no Portão 2 (CI verde + QA com banco/E2E + Revisor §5); `SAA-97` |
| `SAA-135c` | Kit da Central Máxima | alto (conector): plano aprovado pelo Tech Lead + checagem dupla no Portão 2; `SAA-135a` |
| `SAA-136a` | Tela de Concessões e contratos no Admin (só equipe Máxima) | alto (credencial): plano aprovado pelo Tech Lead + checagem dupla no Portão 2; `SAA-135a` |
| `SAA-136b` | Saúde e "testar agora" na tela | alto (credencial): plano aprovado pelo Tech Lead + checagem dupla no Portão 2; `SAA-135b` |
| `SAA-137a` | Registro do Radar | médio; `SAA-135a` |
| `SAA-137b` | Ranking do Radar no Admin | médio; `SAA-137a` |

- **Risco alto (manual vigente §3.8/§4):** plano aprovado pelo Tech Lead e checagem dupla no Portão 2, sem pedir OK ao dono. O dono só aprova, pelo Boss, migration destrutiva/exclusão de dados, envio real a pessoas e pagamentos.
- O PRD 02 ainda repete "risco alto só com OK do dono"; o manual vigente prevalece e o Tech Lead alinha esse texto com o PM.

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
- Concessões legadas sem `config.contratos` precisam do backfill ou continuam na coluna `capabilities` antiga até a `SAA-135a`.
