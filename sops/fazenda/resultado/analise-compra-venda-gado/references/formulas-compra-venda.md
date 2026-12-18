# Fórmulas da análise de compra e venda (planilha da Máxima)

Esta referência explica o que cada número da análise significa e de onde vem cada entrada. **Quem calcula são as Ferramentas Determinísticas** (`calcularResultadoPorCabeca`, `simularCenarioPecuario`, `calcularGanhoCarcaca`); o agente nunca refaz a conta de cabeça. As premissas (custeio, mortalidade, rendimento, metas) são **da própria fazenda** — não existe valor padrão.

## Convenções
- **@ (arroba) = 15 kg de carcaça.** Toda @ desta análise é de carcaça, na compra e na venda.
- **Peso de carcaça = peso vivo × rendimento de carcaça.** O rendimento de entrada (animal magro) e o de saída (animal terminado) são diferentes e vêm da Ficha ou do histórico da fazenda (romaneios).
- **Preço por @** é sempre de uma praça e de uma data (mercado) ou "informado por você" (corretor, leilão, trava, termo).
- **Custeio** é o custo de manter um animal por mês em cada fase (R$/cab/mês), do orçamento da fazenda.

## Entradas e de onde vêm
| Entrada | O que é | Fonte |
|---|---|---|
| Preço de compra (R$/cab) | Quanto se paga por animal, já com frete e comissão | Corretor/leilão (informado) ou mercado |
| @ de compra (@/cab) | Carcaça equivalente do animal na compra | Orçamento ("@ do garrote"), informada; ou carcaça de entrada de `calcularGanhoCarcaca` (peso vivo × rendimento de entrada) dividida pelos 15 kg da @ |
| Fases | Recria a pasto, semiconfinamento, confinamento... cada uma com custeio R$/cab/mês × meses, ou com o custo total da fase por cabeça | Orçamento/Ficha (`custeio_cab_mes` por fase); custo de cocho calculado (`custoConfinamentoPorCabecaReais`) |
| Mortalidade do ciclo (%) | Animais que se espera perder do início ao fim do ciclo | Ficha/orçamento, na base do ciclo |
| @ de venda (@/cab) | Carcaça do animal na saída | Plano do lote/orçamento ("@ do boi"), romaneio |
| Preço de venda (R$/@) | Preço projetado para a data de saída | Mercado (praça e data), trava ou termo |
| Boi gordo atual (R$/@) | Referência do ágio no dia da compra | Mercado (praça e data) |

## Fórmulas — compra (`calcularResultadoPorCabeca`)
- **R$/@ de compra** = preço de compra por cabeça ÷ @ de compra.
- **Ágio (%)** = (R$/@ de compra ÷ R$/@ do boi gordo − 1) × 100. Positivo: paga-se pela @ do animal magro mais do que vale a @ do boi gordo hoje.
- **Custeio total por cabeça** = soma das fases (custeio mensal × meses de cada fase, ou o custo total da fase).
- **Tempo de permanência (meses)** = soma dos meses das fases.
- **Custo final por cabeça** = (preço de compra + custeio total) ÷ (1 − mortalidade do ciclo). A mortalidade é diluída: os animais que chegam ao fim pagam a conta dos que morreram.
- **Receita por cabeça** = @ de venda × preço da @ de venda.
- **Saldo por cabeça** = receita − custo final. **Saldo %** = saldo ÷ custo final.
- **Preço de equilíbrio da @** = custo final ÷ @ de venda — o preço da @ que empata a operação.
- **@ produzidas por cabeça** = @ de venda − @ de compra. **Custo da @ produzida** = custeio total ÷ @ produzidas (sem o preço de compra: mede a eficiência da engorda).

## Como ler o resultado
- **Saldo** mostra o negócio inteiro (compra + engorda + venda); **custo da @ produzida** mostra só a engorda. Um pode estar bom e o outro ruim.
- **Ágio** sozinho não aprova nem reprova: ágio alto exige engorda barata e venda bem feita para o saldo fechar. O julgamento é contra a meta e a tolerância da Ficha.
- **Equilíbrio acima do preço de venda usado** = prejuízo no cenário. Quanto mais perto do preço, mais risco: mostre a sensibilidade.
- **Mortalidade** pesa no custo final de todos os animais, não só no dos que morreram.

## Fórmulas — embarcar × segurar (`simularCenarioPecuario`)
- **Peso final** = peso de hoje + GMD × dias até o embarque.
- **@ por cabeça** = peso final × rendimento de carcaça ÷ 15 kg. O rendimento é sempre informado (Ficha ou histórico); nunca o padrão da ferramenta.
- **Custo da fase** = custo diário por cabeça × dias.
- **Lucro por cabeça** = @ por cabeça × preço da @ − (valor de entrada do animal + custo da fase).
- **Ponto de equilíbrio da @** = (valor de entrada + custo da fase) ÷ @ por cabeça.
- **Matriz de sensibilidade**: o mesmo cálculo variando o GMD e o preço da @, para mostrar quanto o resultado depende de cada um.
- Para comparar duas datas de embarque, use o mesmo valor de entrada nos dois cenários e o preço da @ de cada data, com fonte.

## Fórmulas — rendimento e romaneio (`calcularGanhoCarcaca`)
- **Carcaça de entrada** = peso vivo de entrada × rendimento de entrada.
- **Carcaça de saída** = peso de carcaça do romaneio (quando houver) ou peso vivo final × rendimento de saída.
- **Rendimento de saída (%)** = carcaça de saída ÷ peso vivo final × 100.
- **GDC (kg/dia)** = (carcaça de saída − carcaça de entrada) ÷ dias.
- **@ produzidas** = ganho de carcaça ÷ 15 kg.
- **Rendimento do ganho (%)** = ganho de carcaça ÷ ganho de peso vivo × 100.
- Rendimento abaixo da meta no romaneio: conferir jejum e pesagem de saída, acabamento, classificação e descontos do frigorífico antes de concluir.
