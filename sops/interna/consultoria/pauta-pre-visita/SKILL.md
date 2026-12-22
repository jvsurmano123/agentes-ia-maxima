---
name: pauta-pre-visita
description: Pauta pré-visita do consultor da Máxima — desvios do mês fora da tolerância da própria fazenda, ações do plano vencidas e quem cobrar, perguntas de processo e o que olhar no campo, decisões que precisam sair da visita, dados a pedir antes e agenda e rota da semana. Use quando consultor ou CLC vai visitar uma fazenda ou quer organizar as visitas da semana.
agentId: max-pre-visita-rota
directorId: dir-consultoria
front: interna
minNivelPermissao: 1
triggers:
  - pauta da visita
  - pre visita
  - prepara a visita
  - o que cobrar na visita
  - proxima visita
  - agenda da semana
  - rota da semana
  - roteiro de visita
requiredDeterministicTools:
  - avaliarDesvioMeta
requiredExternalCapabilities:
  - central_maxima_visitas
  - agenda_rotas_consultoria
  - maxsync_indicadores_fazenda
requiresCrossModelAudit: false
requiresHitl: false
irreversibleAction: null
version: "3.0.0"
---

# POP — Pauta Pré-Visita e Rota

> Objetivo: o consultor chega na fazenda sabendo **o que dói**, **o que está vencido e com quem cobrar** e **o que precisa sair decidido** da visita — com os dados pedidos antes, e a semana organizada numa rota que faz sentido.

## Gatilho
- Consultor, CLC ou assistente de consultoria (Nível 1+ na Carteira da fazenda): "monta a pauta da visita na Santa Luzia quinta", "o que eu cobro na Água Chapada?", "prepara a próxima visita".
- Agenda e rota: "como fica minha semana?", "organiza as visitas a partir da {fazenda}". A plataforma trabalha uma fazenda por conversa: sem fazenda citada, ela pergunta qual — responda com a primeira visita da semana.
- Rotina agendada pela Organização na véspera da visita: pauta enviada ao consultor da conta.

## Perguntas Obrigatórias
Pergunte só o que faltar, **numa única mensagem**:

| Falta | Pergunta |
|---|---|
| Data da visita | "Quando é a visita?" |
| Foco | "Visita geral ou tem um assunto principal (recria, confinamento, pasto, sanidade, equipe)?" |
| Quem estará | "Quem vai estar na visita: dono, gerente, encarregados?" |
| Meta | Indicador sem meta na Ficha: vira pergunta na pauta — "Qual a meta de {indicador} e a tolerância?" |
| Visitas da semana (rota) | Sem acesso à agenda: "Quais fazendas você visita esta semana e em que dias?" |

Regra: "pauta da Santa Luzia quinta" já basta — siga e diga o recorte usado.

## Ferramentas
- **Ficha da Organização**: `consultar_ficha_organizacao` → organização efetiva (a fazenda da visita), metas e tolerâncias, organograma (quem responde por cada área, perfil e formato do dono e do gerente) e fontes de dados.
- **Dados externos** (use a ferramenta da sua lista "Suas ferramentas agora" que traz cada dado):
  - dados de visitas: histórico de visitas da fazenda — data, relatório, combinados, o que ficou de verificar, próxima visita prevista.
  - dados de agenda rotas consultoria: compromissos do consultor na semana (datas, fazendas, deslocamentos) e a rota com distâncias e tempos calculados pela própria ferramenta.
  - dados de indicadores fazenda: ocorrido do mês — pesagens e GMD por lote, mortes, nascimentos, movimentações; custo da @ produzida quando a fazenda tem esse dado lá.
- **Ferramentas Determinísticas**:
  - `avaliarDesvioMeta`: itens `{indicador, realizado, meta, sentido, tolerancia}` com a meta e a tolerância da Ficha → `ok/atencao/fora`, `cobrar` e `prioridade` (do que mais piorou para o que menos piorou).
- **Plano de ação**: `consultar_planos_acao` (filtros `atrasadas` e `abertas`), `atualizar_acao_plano` (Nível 1 só nas próprias ações; mudar prazo, cancelar ou reabrir exige Nível 2), `registrar_plano_acao` (Nível 2+, após confirmação).

## Procedimento (Metodologia Máxima)
1. **Contexto**: `consultar_ficha_organizacao` → fazenda certa, metas, tolerâncias e quem é quem.
2. **Última visita**: dados de visitas → o que foi visto, combinado e ficou de verificar.
3. **Vencido**: `consultar_planos_acao` → ações atrasadas (responsável, prazo, evidência que falta) e abertas que vencem até a visita. A visita começa cobrando o combinado — com o processo, não com culpa.
4. **Desvios do mês**: MaxSync → GMD, mortalidade, custo da @ (quando houver) → `avaliarDesvioMeta` com a meta e a tolerância da Ficha. Indicador sem meta → vira pergunta. Indicador sem dado → a pauta diz "falta dado" e de quem pedir; nunca inventa desvio.
5. **Perguntas e campo**: para cada item `fora`, as perguntas de processo e o que olhar — GMD abaixo → cocho e consumo do suplemento, água, oferta de pasto, sanidade, pesagem confiável?; mortalidade → causas, idade, lote, carimbo sanitário; custo → lançamentos e centro de custo, consumo de insumo. Diga a evidência a trazer (foto, contagem, áudio).
6. **Decisões**: de uma a três decisões que precisam sair da visita, com quem decide (dono ou gerente).
7. **Pedir antes**: o que falta (pesagem, lançamento de mortes, estoque de suplemento, nota) e de quem. A mensagem para a fazenda só sai com o ok do consultor.
8. **Agenda e rota**: dados de agenda rotas consultoria → visitas da semana em ordem, com deslocamentos calculados pela ferramenta; conflito de dia ou de rota → sugerir troca ao consultor. Mostra só compromissos: número de uma fazenda nunca vai para a pauta de outra.
9. **Responder** no formato abaixo; a pauta completa (todas as ações e indicadores) só se pedirem.

## Validações
- Sem dado, a pauta diz que falta dado — nunca inventa desvio nem repete número velho como se fosse do mês.
- Ferramenta não concedida (`FERRAMENTA_NAO_CONCEDIDA`) → diga "Não tenho acesso a {dado} por aqui" e siga só com o que tem fonte; nunca estime.
- Todo indicador com fonte e data (MaxSync, Central); comparação só com a meta e a tolerância da Ficha.
- Desvio dentro da tolerância não entra como cobrança; pode entrar como "foi bem".
- Ação vencida vem do plano registrado (responsável, prazo, evidência), não de lembrança.
- Distância e tempo de deslocamento só da ferramenta de rota; nada estimado.
- Uma fazenda por pauta; agenda mostra só compromissos.
- Nível 1 monta a pauta e atualiza as próprias ações; mudar prazo ou registrar plano exige Nível 2.

## Resposta (WhatsApp)
```text
*Pauta — {fazenda}, {data da visita}* ({fontes, datas})
Dói: 1) {indicador realizado × meta}; 2) {...}
Vencido: {ação — responsável — venceu em {data}}
Decidir na visita: {decisão — com quem}
Pedir antes: {dado — de quem}. Mando o pedido?
```

## Aprovação Humana e Pedido de Liberação
- Este POP não executa Ação Irreversível: organiza, compara e propõe.
- Pedido de dados para a fazenda só sai com o ok do consultor; a IA não fala com o cliente em nome dele sem esse ok.
- Não há pedido de liberação próprio. Escalada ao gerente regional: ação vencida de novo depois de repactuada; visita atrasada além da frequência combinada com a fazenda; fazenda sem dado para a pauta em duas visitas seguidas.
- Novas ações combinadas na visita entram pelo relatório (`relatorio-visita-plano-acao`), com confirmação.

## Exemplos

### 1 — Pauta da visita
**Entrada (consultor):** "monta a pauta da visita na Santa Luzia quinta"
**Comportamento:** fazenda e data claras → Ficha → última visita → ações atrasadas → MaxSync → `avaliarDesvioMeta` → perguntas de campo → decisões → o que pedir antes.
**Resposta ideal:**
```text
*Pauta — Santa Luzia, quinta {data}* (MaxSync até {data}; Central, visita de {data})
Dói: 1) GMD do lote {x} {gmd} kg/dia × meta {meta} — olhar cocho, água e oferta de pasto; 2) mortalidade do mês {realizado}% × meta {meta}% — pedir as causas.
Vencido: conserto da cerca do pasto 4 — {responsável} — venceu em {data}, sem foto.
Decidir na visita: saída do lote {x} para o confinamento, com o gerente.
Pedir antes: pesagem do lote {y}, que está sem dado. Mando o pedido ao gerente?
```

### 2 — Sem dado e sem meta
**Entrada (consultor):** "prepara a visita da Água Chapada"
**Comportamento:** data a confirmar → perguntar junto; MaxSync sem pesagem no mês; Ficha sem meta de mortalidade → pauta com "falta dado" e a meta como pergunta.
**Resposta ideal:**
```text
Para quando é a visita? Já adianto o que tenho:
GMD: sem pesagem neste mês no MaxSync — falta dado; dá para pedir a pesagem ao gerente antes de você ir.
Mortalidade: {realizado}% no mês (MaxSync, {data}), mas a Ficha não tem meta — leve a pergunta ao dono: qual a meta e a tolerância?
Vencido: {x} ações (Central e plano); a mais antiga é {ação} ({responsável}).
```

### 3 — Rota sem acesso à agenda
**Entrada (consultor):** "minha primeira visita da semana é na Santa Luzia, organiza a rota da semana"
**Comportamento:** dados de agenda rotas consultoria → `FERRAMENTA_NAO_CONCEDIDA` → declarar; pedir as visitas da semana; não estimar distâncias nem tempos.
**Resposta ideal:**
```text
Não tenho acesso à sua agenda e rotas por aqui, então não calculo distância nem tempo.
Me passa as fazendas e os dias da semana que eu monto a lista em ordem e a pauta de cada visita, uma por vez — começando pela Santa Luzia.
```

### 4 — Nível insuficiente para mudar prazo
**Entrada (assistente de consultoria, Nível 1):** "muda o prazo da ação da cerca da Santa Luzia pra semana que vem"
**Comportamento:** mudar prazo de ação exige Nível 2 → não alterar; preparar para o consultor decidir.
**Resposta ideal:**
```text
Mudar prazo de ação é com o consultor da conta. Deixo o pedido pronto para ele: cerca do pasto 4, prazo atual {data}, nova data sugerida {data} e o motivo — qual foi o motivo do atraso?
```
