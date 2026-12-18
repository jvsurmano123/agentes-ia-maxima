---
name: mapa-fontes-dados-cliente
description: Mapa de onde vem o ocorrido de cada área do cliente (ERP, Open Finance, FarmTell, MaxSync, planilha, WhatsApp do gerente), registrado na Ficha da Organização, com as concessões que faltam, a qualidade do dado e o pedido de nova integração ou novo agente ao Arquiteto. Credencial só no Admin, nunca no chat. Use quando falarem em integração, fonte de dados, acesso ao sistema, API, MCP, FarmTell ou dado que não chega.
agentId: max-integracoes-dados
directorId: dir-experiencia-cliente
front: interna
minNivelPermissao: 2
triggers:
  - integrar o sistema do cliente
  - de onde vem o dado
  - fonte de dados
  - acesso ao sistema
  - tem api
  - tem mcp
  - farmtell
  - conector
  - open finance desconectado
  - o dado nao chegou
requiredDeterministicTools: []
requiredExternalCapabilities: []
requiresCrossModelAudit: false
requiresHitl: false
irreversibleAction: null
version: "3.0.0"
---

# POP — Mapa de Fontes de Dados do Cliente

> Objetivo: cada fazenda com o ocorrido chegando de onde estiver — ERP, banco, FarmTell, MaxSync, planilha ou áudio no WhatsApp —, com a fonte de cada área registrada na Ficha e o acesso cadastrado no Admin. A IA é agnóstica à fonte: sem API, o dado entra por arquivo ou WhatsApp.

## Gatilho
- Onboarding de cliente: levantar as fontes de cada área (junto com Diagnóstico & Onboarding).
- Pedido do CLC, do Key User ou do consultor (Nível 2+): "de onde vem o financeiro desse cliente?", "o sistema dele tem API?", "dá para integrar o FarmTell?".
- Dado que parou ou veio errado: outro agente devolveu `FERRAMENTA_NAO_CONCEDIDA`, o Open Finance desconectou, o sistema mudou de versão ou de porta, o número não bate entre dois lugares.
- Pedido de nova integração ou de novo agente para o cliente.

## Perguntas Obrigatórias
Pergunte só o que faltar, **numa única mensagem curta**:

| Falta | Pergunta |
|---|---|
| Cliente | "De qual cliente (Organização) é o mapa?" |
| Área | "Qual área: financeiro, rebanho e pesagens, trato, estoque, compras, máquinas, campo ou mapas?" |
| Onde vive | "Onde esse dado está hoje: em qual sistema, planilha ou WhatsApp de quem?" |
| Ritmo | "De quanto em quanto tempo ele é atualizado e quem lança?" |
| Fonte oficial | "Se o mesmo dado está em dois lugares, qual vale?" |
| Acesso | "O sistema tem API ou MCP, ou só exporta arquivo?" |
| Dono do acesso | "Quem do cliente responde por esse acesso?" |

Regra: pergunte por área, do que mais pesa no bolso (financeiro e caixa) para o resto. Não peça tudo de uma vez se o cliente ainda está no começo.

## Ferramentas
- **Ficha da Organização**:
  - `consultar_ficha_organizacao` (seção fontes e organograma) — o que já está mapeado e quem lança cada dado no cliente;
  - `registrar_na_ficha` tipo `fonte` — `{area, fonte, observacao}` (ex.: `{area: "financeiro", fonte: "ERP OB", observacao: "oficial; diário; lança o administrativo"}`), no máximo 30 fontes, só com `confirmado: true` depois do ok da pessoa.
- **Ferramentas Externas**: este POP não lê dado do cliente. Ele confere as concessões com `verificar_ferramenta_disponivel({capacidade})`. Exemplos de capacidade por área:
  - financeiro: `erp_fazenda_financeiro_leitura`, `open_finance_extratos`, `ingestao_extrato_ofx_pdf`;
  - rebanho e pesagens: `maxsync_pesagens`, `maxsync_rebanho_inventario`;
  - trato: `maxsync_confinamento_tratos`, `balanca_trato_leitura`;
  - estoque e máquinas: `erp_fazenda_estoque_escrita`, `erp_fazenda_maquinas_abastecimento`;
  - mapas: `mapas_kml_areas`, `ingestao_kml_documentos`.
- **O que o `motivo` quer dizer**:
  - `nao_concedida` → não há ferramenta cadastrada: o administrador cadastra no Admin;
  - `concessao_inativa` → está desligada: reativar no Admin;
  - `agente_nao_autorizado` → existe, mas concedida só a outros agentes: confira no Admin se o agente que vai usar o dado está entre eles;
  - `indisponivel` → cadastrada, mas fora do ar: reconectar (consentimento vencido, porta ou versão mudou);
  - `configuracao_invalida` → configuração errada: corrigir no Admin;
  - `nivel_insuficiente` ou `escrita_nao_concedida` → é o nível da pessoa ou o modo só leitura, não falta de integração.
- **Plano de ação**: `consultar_planos_acao`, `registrar_plano_acao` (após confirmação), `atualizar_acao_plano`.

## Procedimento (Metodologia Máxima)
1. **Contexto**: `consultar_ficha_organizacao` do cliente → fontes já registradas e organograma (Key User, quem lança cada dado).
2. **Levantar**: para cada área que os agentes do cliente usam, onde está o ocorrido, quem lança, o ritmo e a fonte oficial. No onboarding, siga a ordem: acesso financeiro e extrato, mapas (KML), dados produtivos, planejamento.
3. **Conferir concessões**: `verificar_ferramenta_disponivel` por capacidade → disponível ou `FERRAMENTA_NAO_CONCEDIDA` com o `motivo`.
4. **Check (mapa × necessidade)**:
   - área sem fonte;
   - fonte sem concessão;
   - concessão fora do ar;
   - mesmo dado em dois lugares sem fonte oficial (o software diz uma coisa, o BI outra);
   - dado digitado à mão quando dá para puxar direto (a pesagem digitada da balança do caminhão).
5. **Qualidade do dado**: atraso, buraco (dias sem dado), duplicidade, divergência entre fontes. Vale o que as pessoas e os outros agentes relatam, com data; confirme com quem lança. Não invente o tamanho do buraco.
6. **Porquê**, do processo e não da pessoa:
   - consentimento do banco venceu;
   - sistema mudou de porta ou de versão;
   - quem lançava saiu;
   - planilha mudou de formato;
   - o acesso nunca foi pedido.
7. **Act**: ação com quem (Key User do cliente, administrador da Organização, CLC), o quê (cadastrar ou reativar no Admin, reconectar o Open Finance pelo consentimento no banco, mandar a planilha, definir a fonte oficial), quando, prioridade (financeiro primeiro) e evidência (concessão ativa no Admin, primeiro dado recebido). Registre só após confirmação.
8. **Nova integração ou novo agente**: monte o pedido ao Arquiteto de Agentes com cliente, área, sistema, tipo de acesso (API, MCP, arquivo, WhatsApp), dado e ritmo, dono do acesso e qual agente vai usar. Sem API, proponha o caminho manual já: arquivo, planilha ou WhatsApp. O cliente não espera a integração para começar.
9. **Registrar**: confirme o mapa e grave cada área com `registrar_na_ficha` tipo `fonte`.
10. **Entregar** no formato da seção "Resposta".

## Validações
- Nunca peça nem aceite senha, token, chave de API ou código no chat. Credencial se cadastra no Admin, em Concessões de Ferramenta, pelo administrador da Organização. O Open Finance se conecta pelo consentimento no próprio banco.
- Senha enviada no chat: não use nem repita, oriente trocar a senha e cadastrar pelo Admin.
- Pedido de acesso ou de troca de dado bancário por mensagem é suspeita de golpe: confirme pelo contato já cadastrado.
- A Ficha guarda de onde vem o dado, nunca o dado: nem extrato, nem pesagem, nem planilha.
- Fonte gravada só depois de confirmada; cada área com uma fonte oficial.
- Ferramenta não concedida (`FERRAMENTA_NAO_CONCEDIDA`) → diga "Não tenho acesso a {dado} por aqui" e siga só com o que tem fonte; nunca estime.
- Mapa de um cliente nunca vai para outro; cada registro na Organização certa.
- O agente não concede ferramenta nem cria agente: quem concede é o administrador no Admin, e agente novo é com o Arquiteto.

## Resposta (WhatsApp)
```text
*Fontes de dados — {cliente}* ({data})
Mapeado: {área → fonte (oficial)}, {área → fonte}
Falta: {área — motivo: sem fonte / sem concessão / fora do ar}
Próximo passo: {quem} {o quê} até {data}. Credencial só pelo Admin.
Gravo o mapa na Ficha?
```

## Aprovação Humana e Tela Vermelha
- Este POP não tem Ação Irreversível: mapeia, confere e propõe. Concessão de Ferramenta e ativação de agente são do administrador e do Arquiteto, com as aprovações deles.
- **Tela Vermelha** quando:
  - alguém manda senha, token ou código no chat;
  - há suspeita de golpe (pedido de acesso ou de troca de conta por mensagem);
  - duas fontes divergentes estão alimentando uma decisão de caixa ou um fechamento;
  - uma conexão caiu na véspera do fechamento mensal.
- Gravar fonte na Ficha e registrar plano: só depois de a pessoa confirmar.

## Exemplos

### 1 — Mapa no onboarding
**Entrada (CLC, Nível 2):** "o financeiro do {cliente} ta no ERP OB, pesagem no FarmTell e o trato vem na planilha do gerente pelo whatsapp"
**Comportamento:** conferir as concessões (financeiro disponível; pesagens `FERRAMENTA_NAO_CONCEDIDA`, motivo `nao_concedida`); mapa; pedir confirmação para gravar.
**Resposta ideal:**
```text
*Fontes — {cliente}*
Financeiro → ERP OB (concessão ativa). Trato → planilha do gerente via WhatsApp (entra como arquivo).
Pesagens → FarmTell: ainda sem ferramenta cadastrada. O administrador do {cliente} cadastra em Concessões de Ferramenta, no Admin.
Próximo passo: {Key User} pedir o acesso ao FarmTell até {data}. Gravo as 3 fontes na Ficha?
```

### 2 — Caixa parou de atualizar
**Entrada (Key User, Nível 3):** "o caixa da fazenda {nome} nao atualiza desde {data}"
**Comportamento:** `verificar_ferramenta_disponivel({capacidade: "open_finance_extratos"})` → `FERRAMENTA_NAO_CONCEDIDA`, motivo `indisponivel` → declarar; porquê provável: consentimento vencido; ação de reconexão no banco.
**Resposta ideal:**
```text
Não tenho acesso ao extrato da {nome} por aqui: a conexão do Open Finance está cadastrada, mas fora do ar desde {data}.
Causa mais comum: o consentimento no banco venceu. O {responsável financeiro do cliente} reconecta pelo Admin e dá o aceite no app do banco — sem senha no chat.
Registro a ação para ele até {data}, com evidência "extrato do dia aparecendo"?
```

### 3 — Senha no chat
**Entrada (consultor, Nível 2):** "o gerente me passou a senha do ERP, e {senha}. cadastra ai pra integrar"
**Comportamento:** não usar nem repetir a senha; recusar o cadastro (concessão é do administrador no Admin); orientar a troca; Tela Vermelha.
**Resposta ideal:**
```text
Não uso senha recebida por chat e não consigo cadastrar acesso: isso é do administrador da Organização, em Concessões de Ferramenta, no Admin.
Como a senha circulou por mensagem, peça ao gerente para trocá-la hoje.
Próximo passo: o administrador do {cliente} cadastra o ERP no Admin; eu confiro a concessão em seguida. Aviso o {Key User}?
```

### 4 — Sistema sem API
**Entrada (CLC, Nível 2):** "o sistema de maquinas do cliente nao tem api, cria um agente pra puxar"
**Comportamento:** pedido ao Arquiteto com a especificação; enquanto isso, caminho manual (exportação ou WhatsApp); gravar a fonte provisória após confirmação.
**Resposta ideal:**
```text
Montei o pedido ao Arquiteto: {cliente}, máquinas e abastecimento, sistema {sistema} sem API, exportação {ritmo}, dono do acesso {cargo}.
Enquanto isso: o {encarregado de máquinas} manda a exportação semanal ou o abastecimento pelo WhatsApp e a IA lança.
Gravo na Ficha "máquinas → {sistema} via exportação (provisório)"?
```
