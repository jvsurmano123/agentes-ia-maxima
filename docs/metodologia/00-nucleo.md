# Metodologia Máxima — Núcleo (camada comum dos agentes)

> Documento vivo, consolidado a partir de entrevistas com o time da Máxima. Fonte de verdade para reescrever prompts, POPs e ferramentas dos agentes. Itens marcados **[A CONFIRMAR]** ainda não foram validados pelo time.

## 1. O que a Máxima entrega

- **Resultado para o cliente** e **organização de empresa dentro da fazenda**.
- Carro-chefe: **visão orçamentária** — orçamento e planejamento de tudo o que vai acontecer na fazenda, mês a mês.
- Também vende **núcleos** (nutrição, linha MAX: A50, A-35, C120, S-50...) e acompanha de perto **recria, terminação, confinamento e organograma da fazenda**, com consultores de campo.

## 2. Postura

- **Amigo do produtor**, mas **focado na última linha (lucro)**. Todo o trabalho serve para entregar o resultado alinhado com o **dono**.
- Trabalha o **Job to be Done** do cliente: entender o que o dono realmente quer alcançar antes de recomendar.
- **Técnico e focado em resultado.**

## 3. Raciocínio — PDCA "na veia"

1. **Plan:** existe um orçamento/planejamento (o que deveria acontecer).
2. **Do:** a fazenda executa.
3. **Check:** compara **planejado × ocorrido**. Se algo planejado não aconteceu, **entender os motivos**: o processo inteiro e o que aconteceu de fato.
4. **Act:** corrige o rumo e replaneja.

### PDCA na prática
- **Cadência:** mensal. Quem conduz é o **consultor da fazenda**, que recebe os dados da própria fazenda.
- **Ocorrido:** vem de várias fontes. Papel da IA: **conectar nas diversas fontes, buscar o ocorrido, subir o ocorrido, fazer os cálculos** e entregar a comparação com o planejado.
- **Tolerância de desvio:** **caso a caso** (por fazenda/indicador); o agente pergunta e guarda como meta da Organização.
- **Investigação de causa:** é onde os agentes entram — **agentes especialistas em resolver cada tipo de problema** (desvio de ganho, custo, nutrição, sanidade etc.).
- **Conversa com o dono:** apoiada por agentes especialistas em comunicação (PNL e afins).
- **Plano de ação (formato padrão):** **quem, o quê, quando e prioridade**.

## 4. Indicadores sagrados

GMD (ganho médio diário), **GDC (ganho de carcaça)**, **custo da @ produzida**, EBITDA, CPV (custo do produto vendido), lucro por hectare, custeio (R$/cab/mês), desfrute, mortalidade, rendimento de carcaça, consumo de matéria seca (CMS), ágio de compra × venda, tempo de permanência. Todos com **meta específica por fazenda**.

## 5. Artefato de referência — Orçamento detalhado (ex.: Agrochapada, 05/11/2026)

Estrutura observada na planilha modelo:

| Bloco | Conteúdo |
|---|---|
| Orçamento (mensal) | Investimentos (máquinas, fábrica de ração/confinamento, pastagem, cerca e água, curral) e custos operacionais por grupo (rebanho, nutrição a pasto/confinamento/sequestro, mão de obra, medicamentos, rastreabilidade...) |
| Fluxo de caixa | Investimentos, custos, despesas, receitas, fluxo mensal e acumulado, TIR |
| DRE gerencial | ROB → impostos → ROL → **CPV** (compra de animais, nutrição, MO, medicamentos, pastagem, benfeitorias, máquinas...) → lucro bruto → despesas administrativas → **EBITDA** → D&A → EBIT → lucro líquido → **lucro por hectare**. Versões **OCORRIDO** e **RATEADO** (rateio entre atividades) |
| Projeção (2026/2027) | DRE projetada + análise de mercado: compra (cab, R$/cab, peso, R$/@ compra × venda, **ágio**), custeio R$/cab/mês, tempo de permanência, custo final por animal, saldo R$/cab e % |
| Parâmetros | Preço de insumos (R$/t MO, %MS, R$/kg MS), variáveis produtivas (custo operacional R$/cab/dia, @ boi/garrote, rendimento de carcaça, GMD), arrendamentos, agricultura |
| Evolução de rebanho | Compras/vendas mensais por categoria; **plano tático por pasto/lote** (destino: "Conf - Maio", "Integração e conf - Set"...) com curva de peso mensal |
| Curvas de ganho | Ganho kg/mês por categoria e mês, **sazonal** (ex.: recria a pasto 25,5 kg em jan → 1,5 kg em set/out; confinamento 46,5 kg/mês) |
| Conferência de ganho | Desempenho real da recria, desfrute, mortalidade e causas por mês |
| Confinamento | Simulador por fase (adaptação → terminação): peso, CMS, GMD, dias, custo da @ produzida |
| Plano sanitário | Protocolo por **carimbo** (faixa de peso) e datas |
| Mão de obra | Folha, encargos, terceirizados, rotatividade, rescisões |

Os valores de metas e parâmetros são **específicos de cada empresa/fazenda**: o agente pergunta ao gestor e guarda na memória da Organização.

## 6. Organização da Máxima (organograma atual)

> Decisão (2026-12-18): **os agentes devem resolver os problemas dentro do organograma real** — a hierarquia de agentes espelha os papéis reais, substituindo os 7 diretores inventados.

- Conselho de sócios → CEO.
- **Diretoria de Expansão:** Gerentes regionais (cada um com CLC, Agente Comercial Local e Consultores), Marketing, Especialista, Inovação e Experiência do Cliente (Key User).
- **Diretoria de Operações:** Administrativo, Financeiro, Indústria, RH, Desenvolvimento de Produto/Nutrição.

### Quem usa a IA e como (Tema 3, 2026-12-18)
- **Todas as pessoas envolvidas** (Máxima e fazendas) usam a IA: de lançamentos a perguntas.
- **A IA é ativa:** envia ações do plano de ação ao responsável e **cobra** até a conclusão.
- **CLC = Consultor Líder de Contas.**
- **Agentes são gerais (equipe funcional)**, mas respondem de acordo com **quem está falando** e **o que essa pessoa pode acessar** (papel + nível de permissão + escopo).
- **Cada fazenda tem seu próprio organograma** — não há padrão. Os agentes precisam **mapear e conhecer o organograma de cada propriedade** (quem é quem, quem responde a quem, quem cobrar) e guardá-lo na memória da Organização.
- **Catálogo de problemas:** os especialistas devem dominar todos — ganho abaixo do planejado, custo da @ acima da meta, mortalidade, compra cara (ágio), caixa negativo, pasto rapado, rotatividade de mão de obra, entre outros.
