# Produto — Ecossistema Máxima IA (Max)

> Documento canônico de produto do **Ecossistema Máxima IA (Max)**. Vocabulário oficial em [GLOSSARY.md](../GLOSSARY.md) e decisões estruturais em [adr/](adr/).

## 1. O que é o Max

O **Max** é o cérebro da Metodologia Máxima rodando 24/7 no WhatsApp para proteger o resultado financeiro (lucro do dono) das **Organizações** atendidas e da operação interna da Máxima Agronegócios.

Ele não é um ERP nem um sistema de cadastro: opera como **serviço gerenciado ("chave na mão")**. A equipe da Máxima configura nos bastidores as conexões (MCPs, APIs, plataformas e planilhas), a **Ficha da Organização** e os **POPs**; o cliente e sua equipe apenas conversam no WhatsApp.

## 2. Princípios inegociáveis do produto

| # | Princípio | Regra prática |
| :--- | :--- | :--- |
| P1 | **100% WhatsApp para o usuário** | Nenhuma tela, link de painel ou página web para cliente. Toda conversa, confirmação, entrega de documento (PDF) e decisão acontece no WhatsApp. |
| P2 | **Painel Admin só da equipe Máxima** | O único painel web existente é o **Painel Admin Interno**, exclusivo da equipe Máxima para conectar MCPs/plataformas, gerir a Ficha, acompanhar exceções, custo e qualidade. |
| P3 | **Trava humana mantida via Pedido de Liberação** | A trava de segurança para **Ação Irreversível** ou divergência crítica continua obrigatória, mas sem tela para o cliente: vira um **Pedido de Liberação** no privado do responsável no WhatsApp (com código de 4 caracteres e confirmação em 2 passos: `LIBERA` e depois `SIM`). Silêncio nunca libera, e a ação roda uma vez só (ADR-0019). |
| P4 | **Leitura livre, escrita só com liberação** | O Max não espelha banco de negócio (ADR-0008): consulta **Ferramentas Externas** ao vivo e só executa escrita/efeito definitivo após **Aprovação Humana**. |
| P5 | **Meta é sempre da própria Organização** | Nenhum benchmark universal ou comparativo entre fazendas como meta (ADR-0011). Todo desvio é julgado contra a **Meta** e a tolerância da **Ficha da Organização**. |
| P6 | **Cálculo em ferramenta, nunca de cabeça** | Todo número de resultado vem de **Ferramenta Externa** ou **Ferramenta Determinística**, sempre com origem rotulada. |
| P7 | **Mídia confirmada antes de gravar** | Áudio, foto, planilha ou PDF enviados pelo usuário exigem confirmação explícita antes de virar dado ou registro. |
| P8 | **Proatividade governada pelo Porteiro de Envio** | Toda mensagem ativa (rotinas, **Cobrança Ativa**, alertas e avisos) passa por um **Porteiro de Envio** único com checagem de destino, permissão, preferência da pessoa, horário da Organização e auditoria, sem cota fixa por papel (ADR-0020). Dado sensível nunca vai a grupo. A pessoa controla o que recebe com `parar`, `pausar`, `só à tarde` e `voltar`. O volume é medido e gera alerta no Admin; o **Pedido de Liberação** nunca é barrado por volume ou preferência, e só os lembretes dele esperam o horário. |
| P9 | **Ações críticas de plataforma** | Envio real a pessoas, pagamento, exclusão de dados e migration destrutiva exigem aprovação explícita do dono. |

## 3. Públicos e canais

| Público | Canal | O que faz |
| :--- | :--- | :--- |
| **Dono da fazenda / diretoria** | WhatsApp (privado e grupos) | Recebe resumo curto priorizado por impacto financeiro, libera ou nega **Pedidos de Liberação** no privado e acompanha **Indicadores Sagrados** contra a **Meta**. |
| **Gerente / técnico** | WhatsApp | Consulta números, envia planilhas/relatórios, acompanha **Plano de Ação**, responde aos pedidos da equipe (prazo, repasse, prova duvidosa) e só é acionado quando a ação emperra. |
| **Operação de campo / vaqueiro** | WhatsApp (áudio, foto e texto curto) | Registra ocorrências, vê as próprias ações com `pendências` e conclui com a prova, pede prazo ou passa adiante, sem formulário. |
| **CLC (Consultor Líder de Contas)** | WhatsApp | Conduz o **PDCA** mensal da **Carteira**, prioriza visitas e acompanha desvios das fazendas. |
| **Equipe interna da Máxima** | WhatsApp + **Painel Admin Interno** | Opera o serviço gerenciado no Admin (MCPs, plataformas, Ficha, POPs, Playground, fila de acompanhamento de liberações, exceções e custo). |

## 4. Fluxo da trava humana (Pedido de Liberação no WhatsApp)

A liberação pelo WhatsApp liga por Organização, no Admin, e nasce desligada. A expressão **"Tela Vermelha"** deixa de ser usada com o usuário final (pode permanecer apenas em identificadores internos legados no código). No fluxo voltado às pessoas:

1. Uma **Ação Irreversível**, violação de **POP** ou divergência crítica trava a execução automaticamente.
2. O Max envia um **Pedido de Liberação** no **privado** do responsável indicado nas regras da Organização (nunca em grupo), informando o quê, valor, origem do dado, motivo da trava e código curto do pedido.
3. O responsável responde no próprio WhatsApp (`LIBERA <código>`, `NEGA <código>` ou `DETALHES <código>`, que envia o PDF "Detalhes do pedido" como documento no chat).
4. Liberação exige identidade validada pelo número cadastrado, nível de permissão compatível e confirmação em 2 passos (`SIM`, em até 10 minutos). Áudio, reação, mensagem encaminhada e grupo não decidem. Sem resposta, o Max lembra em 1 h, chama o superior em 3 h e o pedido expira em 12 h.
5. No **Painel Admin Interno**, a equipe da Máxima acompanha a fila de pedidos parados e a trilha de auditoria, sem botão para aprovar com a liberação pelo WhatsApp ligada; desligada, a equipe decide ali, exceto pedido entre fazenda e fábrica.

## 5. Fora de escopo explícito

Não fazem parte do produto (qualquer exceção exige nova decisão do dono e ADR):

- Telas web, portais ou links mobile para o cliente (como página de aprovação, painel "Meu Ciclo", dossiê web ou página de progresso de onboarding).
- Autoatendimento de configuração técnica pelo cliente (integrações, MCPs e POPs são configurados pela equipe Máxima).
- Ranking ou comparativo de desempenho entre fazendas como meta.
- Banco próprio espelhando dados transacionais de ERPs ou sistemas do cliente.

## 6. Decisões do dono para o piloto (20/12/2026)

Não há pendência bloqueante do dono. As respostas consolidadas no PRD 02 (§10) valem para o piloto:

- **Pilotos e POPs:** os dois pilotos (fazenda da Central e Financeiro interno) e todos os 44 POPs, cada um com pelo menos 1 caso de eval verde antes de ligar.
- **Proatividade:** alta, sem cota fixa de mensagens por papel (o "Balde"); o Porteiro mede o volume por pessoa e alerta no Admin. Se mais de 10% das pessoas que receberam mensagem ativa na semana pedirem "parar" ou ficarem em silêncio (5 ou mais mensagens sem responder), o limite volta a ser avaliado pelo dono.
- **Pedido de Liberação:** lembrete em 1 h, escalonamento ao nível acima em 3 h, expiração em 12 h (silêncio nunca libera); dupla liberação por 2 pessoas diferentes acima de R$ 50 mil ou com valor ilegível, e sempre entre fazenda e Máxima; responsável por tipo de trava: pagamento/compra → dono, margem/piso → gerente e auditoria discordante → equipe Máxima.
- **Nome e métricas de sucesso:** "Pedido de Liberação" e a tabela de métricas do PRD 02 (§7) seguem o padrão definido pelo Boss; o dono pode alterar.
- **LGPD:** épico adiado pelo dono em 20/12/2026; valem as regras mínimas já vigentes (credencial só em cofre, Admin só da equipe Máxima e nenhum dado pessoal em log, chat ou tabela compartilhada).
