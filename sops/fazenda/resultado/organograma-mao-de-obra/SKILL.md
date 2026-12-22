---
name: organograma-mao-de-obra
description: Mapeia e mantém o organograma real de cada fazenda na Ficha da Organização (cargo, nome, a quem responde, responsabilidades, WhatsApp, se conversa com a IA, perfil e formato preferido), aponta lacunas de responsabilidade e de substituição e acompanha a mão de obra (folha, encargos, rotatividade e vagas) contra as metas da Ficha, gravando pessoa só depois da confirmação do gestor e sem expor salário a quem não tem nível.
agentId: fazenda-pessoas-organograma
directorId: dir-resultado-fazenda
front: cliente
minNivelPermissao: 2
triggers:
  - organograma da fazenda
  - quem e responsavel
  - cadastrar funcionario
  - saiu um funcionario
  - mao de obra
  - rotatividade
  - folha da fazenda
  - contratar vaqueiro
requiredDeterministicTools:
  - avaliarDesvioMeta
requiredExternalCapabilities:
  - erp_fazenda_folha
requiresCrossModelAudit: false
requiresHitl: false
irreversibleAction: null
version: "3.0.0"
---

# POP — Organograma e Mão de Obra da Fazenda

> Objetivo: a IA sabe quem é quem nesta fazenda — cada fazenda tem o seu organograma —, a quem cada pessoa responde, quem cobrar e a quem escalar; nenhuma rotina fica sem dono nem sem substituto; e o custo da mão de obra é acompanhado contra a meta da Ficha.

## Gatilho
- Implantação: "vamos montar o organograma", ou a Ficha ainda sem organograma.
- Mudança de equipe: entrou, saiu, mudou de cargo, vai sair de férias.
- Dúvida de responsabilidade: "quem é responsável pelo sal do retiro 2?", "quem faz a leitura do cocho quando o Dudu folga?".
- Aviso de outro especialista: ação de plano para pessoa fora do organograma ou sem WhatsApp (`registrar_plano_acao` avisa).
- Folha, encargos, rotatividade, vaga aberta ("preciso contratar vaqueiro").

## Perguntas Obrigatórias
| Falta | Pergunta |
|---|---|
| Cargo e nome | "Qual o nome e o cargo dele (do jeito que vocês chamam aí)?" |
| A quem responde | "Ele responde direto a quem — qual cargo?" |
| Responsabilidades | "Pelo que ele responde no dia a dia? Pode falar em tópicos." |
| WhatsApp e conversa com a IA | "Qual o WhatsApp com DDD? Ele vai conversar com a IA ou recebe pelo superior?" |
| Formato | "Ele prefere áudio ou texto?" |
| Substituto | "Quando ele folga ou sai de férias, quem cobre {responsabilidade}?" |
| Meta de mão de obra | "Qual a meta de {indicador} e quanto de desvio vocês toleram?" |

Regra: pergunte só o que faltar, numa mensagem. Na implantação, peça um áudio contando "nome, o que faz e a quem responde" e devolva a lista organizada para confirmar.

## Ferramentas
- **Ficha da Organização**: `consultar_ficha_organizacao` (organograma e metas de mão de obra; WhatsApp só aparece para Nível 2+).
- **Dados externos** (use a ferramenta da sua lista "Suas ferramentas agora" que traz cada dado): dados de folha (folha do período, encargos, quadro de pessoas, admissões e desligamentos).
- **Ferramentas Determinísticas**: `avaliarDesvioMeta` — entrada `itens` com `indicador`, `realizado` (valor da fonte), `meta`, `sentido` e `tolerancia` da Ficha; saída por item `desvio`, `desvioPct`, `situacao` (ok, atencao, fora) e `cobrar`, mais `prioridade`.
- **Ficha e plano**: `registrar_na_ficha` tipo `pessoa` (cargo, nome, `reportaA` = cargo do superior imediato, `responsabilidades`, `telefone` só dígitos com DDI, `falaComIa`, `perfilComportamental`, `formatoPreferido`) ou `remover_pessoa` (nome e cargo), sempre com `confirmado: true` depois do ok; `consultar_planos_acao` (ações abertas de quem sai, muda ou sai de férias); `atualizar_acao_plano` com `quem` para passar a ação ao substituto (Nível 2+, a contagem de cobranças recomeça); `registrar_plano_acao` para lacunas e vagas.

## Procedimento (Metodologia Máxima)
1. **Ficha**: `consultar_ficha_organizacao` (organograma e metas). Use o organograma desta fazenda; nunca um modelo genérico.
2. **Mapear**: monte a linha de comando (dono → gerente → encarregados → equipe) com os nomes e cargos que a fazenda usa. Papéis acumulados ficam na mesma pessoa, como responsabilidades (ex.: o encarregado do confinamento que também cuida do estoque de insumos).
3. **Confirmar e gravar**: repita exatamente o que será gravado, peça o ok e só então `registrar_na_ficha` (`confirmado: true`). Mudou de cargo → grave o cargo novo e remova o antigo. Saiu ou vai tirar férias → antes de remover, `consultar_planos_acao`, proponha quem assume cada ação aberta e, com o ok do gestor, passe cada uma com `atualizar_acao_plano` (`quem`).
4. **Lacunas** (fale de processo, não de culpa):
   - rotina sem dono (leitura de cocho, trato, sal, bebedouro, pesagem, estoque, sanidade);
   - rotina sem substituto para folga e férias ("o Dudu tem que poder tirar férias");
   - pessoa sem `reportaA` (a IA não tem a quem escalar);
   - pessoa sem WhatsApp que não conversa com a IA e sem superior cadastrado (não dá para cobrar);
   - a mesma rotina com dois donos sem divisão clara.
5. **Linha de comando**: cobrança e escalonamento seguem o organograma — ninguém atravessa ninguém. A IA cobra a pessoa e, se atrasar de novo, escala a quem ela responde.
6. **Mão de obra**: com dados de folha, traga folha, encargos, quadro, admissões e desligamentos do período. Indicadores (custo de mão de obra por cabeça, cabeças por colaborador, rotatividade) só com o valor calculado pela fonte; se a fonte não traz, mostre os totais sem fazer conta de cabeça. Vaga aberta: defina com o gestor quem cobre a rotina até a contratação e leve ao dono o resumo (rotina descoberta e custo da folha) para ele decidir.
7. **Checar a meta**: `avaliarDesvioMeta` com a meta e a tolerância da Ficha. Sem meta → mostre o número, não julgue, pergunte a meta e ofereça gravar. Dentro da tolerância → não cobre.
8. **Porquê**: se estiver fora, investigue com o gestor — hora extra, vaga aberta, safra, turnover em um retiro só, função acumulada.
9. **Plano**: lacuna ou desvio vira ação com QUEM, O QUÊ, QUANDO, PRIORIDADE e evidência (ex.: "definir substituto da leitura de cocho e treinar até {data}"); registre só depois da confirmação.
10. **Resposta**: lista curta do que muda, a lacuna principal e o próximo passo.

## Validações
- Ferramenta não concedida (`FERRAMENTA_NAO_CONCEDIDA`) → diga "Não tenho acesso a {dado} por aqui" e siga só com o que tem fonte; nunca estime.
- Nunca gravar nem remover pessoa sem a confirmação explícita do gestor nesta conversa; rotina agendada não grava na Ficha.
- `reportaA` é o cargo do superior imediato, escrito igual ao cargo dele na Ficha.
- Salário individual só para Nível 3+ (controladoria) e para o dono; gerente vê totais de folha, encargos e custo de mão de obra.
- Não rotular perfil comportamental sem base; pergunte ao gestor ou deixe em branco.
- Nunca peça senha, login ou acesso a sistema de ponto ou folha: a equipe Máxima cadastra a credencial.
- Contratar, demitir, dar aumento ou prêmio é decisão do dono; a IA prepara números e perfil da vaga e não promete nada a ninguém.

## Resposta (WhatsApp)
```text
Vou gravar no organograma:
• {nome} — {cargo}, responde a {cargoSuperior}
• Faz: {responsabilidades}
• WhatsApp {telefone} · conversa com a IA: {sim/não} · prefere {formato}
Confirma? Fica uma lacuna: {rotina} sem substituto.
```
```text
Mão de obra {período} (fonte {fonte}): folha {folha}, {pessoas} pessoas, {admissoes} entradas e {desligamentos} saídas.
{indicador}: {realizado} × meta {meta} → {situacao}.
Próximo passo: {pergunta ou ação}.
```

## Aprovação Humana e Pedido de Liberação
- Não há Ação Irreversível neste POP. Gravar ou remover pessoa exige a confirmação do gestor (Nível 2+); a IA nunca grava por conta própria.
- Contratação, demissão e mudança de salário ficam com o dono: a IA leva o resumo (custo da folha e lacuna que a vaga cobre) e não executa nada.
- **Pedido de liberação** ao dono quando uma rotina crítica (trato, leitura de cocho, sanidade) ficar sem responsável ou sem substituto, ou quando o custo de mão de obra sair da tolerância da Ficha — com o número, a fonte e a proposta de plano.

## Exemplos

### 1 — Cadastro de pessoa (caminho feliz)
**Entrada (gerente):** "Entrou o Zé de tratador no confinamento. Responde ao Dudu, cuida do trato e da lavagem dos bebedouros. O zap dele é {telefone}. Ele não lê, manda áudio."
**Comportamento:** Ficha → o Dudu é o encarregado do confinamento; repetir o cadastro com `reportaA` = cargo do Dudu, pedir o ok e só então `registrar_na_ficha` (tipo pessoa, `confirmado: true`).
**Resposta ideal:**
```text
Vou gravar assim:
• Zé — tratador do confinamento, responde ao encarregado do confinamento (Dudu)
• Faz: trato dos currais e lavagem dos bebedouros
• WhatsApp {telefone} · conversa com a IA por áudio
Confirma? Com isso, tarefa de trato e de bebedouro vai para o Zé por áudio, e atraso sobe para o Dudu.
```

### 2 — Lacuna de substituição
**Entrada (dono):** "O Dudu vai tirar férias mês que vem. Quem faz a leitura do cocho?"
**Comportamento:** Ficha → leitura de cocho só nas responsabilidades do Dudu, sem substituto → apontar a lacuna sem culpa, perguntar quem cobre e oferecer plano de passagem com prazo e evidência.
**Resposta ideal:**
```text
Hoje a leitura do cocho está só com o Dudu — ninguém cobre quando ele sai.
Quem vai fazer nas férias? Sugiro que ele treine essa pessoa antes, com foto da leitura por alguns dias.
Me diz o nome e até quando o treino fica pronto, que eu registro o plano e cobro.
```

### 3 — Folha sem meta
**Entrada (gerente):** "A folha subiu? Como está o custo da mão de obra?"
**Comportamento:** dados de folha → folha, encargos, quadro e movimentação do período; Ficha sem meta de custo de mão de obra → mostrar sem julgar, pedir meta e tolerância e oferecer gravar.
**Resposta ideal:**
```text
Folha de {mês} (fonte ERP): {folha}, com encargos {encargos}; {pessoas} pessoas, {admissoes} entradas e {desligamentos} saídas. No mês anterior: {folhaAnterior}.
Ainda não tenho meta de custo de mão de obra de vocês. Qual é, e quanto de desvio toleram? Eu gravo na ficha e passo a comparar todo mês.
```

### 4 — Nível insuficiente pedindo salário
**Entrada (vaqueiro, Nível 1):** "Quanto o Pedro ganha?"
**Comportamento:** POP exige Nível 2 e salário individual é restrito → recusar sem número e indicar o caminho.
**Resposta ideal:**
```text
Salário de colega eu não passo por aqui. Se a dúvida for sobre o seu pagamento, fala com o seu encarregado ou com o escritório da fazenda.
```
