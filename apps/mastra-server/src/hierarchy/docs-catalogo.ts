/**
 * Docs gerados a partir do catálogo de agentes: `docs/03-catalogo-agentes-e-pops.md` e a
 * seção 5 do `docs/01-arquitetura-ecossistema-ia.md`.
 *
 * A saída é determinística (sem datas), para que `docs-catalogo.test.ts` acuse docs
 * desatualizados. Regenere com `pnpm docs:catalogo`; não edite esses trechos à mão.
 */
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { agenteNaEquipe, type OrganizacaoTipo } from "@maxima/shared-types";
import { METODOLOGIA_DETERMINISTIC_TOOL_IDS } from "../agents/factory.js";
import type { MaximaAgentDefinition } from "./catalog.js";

const INICIO_SECAO_DOC01 = "## 5. Catálogo de Agentes";
const FIM_SECAO_DOC01 = "## 6. Estrutura Final do Monorepo";

const esc = (s: string) => s.replace(/\|/g, "\\|");
const code = (xs: readonly string[]) => (xs.length ? xs.map((x) => `\`${x}\``).join(", ") : "—");

function subpastas(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
}

/** `nome do POP` → `<frente>/<área>`, a partir de `sops/<frente>/<área>/<pop>/SKILL.md`. */
export function mapearPastasDosPops(sopsDir: string): Map<string, string> {
  const mapa = new Map<string, string>();
  for (const frente of subpastas(sopsDir)) {
    for (const area of subpastas(path.join(sopsDir, frente))) {
      for (const pop of subpastas(path.join(sopsDir, frente, area))) {
        if (existsSync(path.join(sopsDir, frente, area, pop, "SKILL.md"))) mapa.set(pop, `${frente}/${area}`);
      }
    }
  }
  return mapa;
}

/** Equipes por tipo de Organização (ADR-0012): quantos agentes e quais Diretorias cada uma recebe. */
function equipes(catalogo: readonly MaximaAgentDefinition[]) {
  const da = (tipo: OrganizacaoTipo) => {
    const agentes = catalogo.filter((a) => agenteNaEquipe(a, tipo));
    const diretorias = [...new Set(agentes.filter((a) => a.tier === 1).map((a) => a.metodologia?.diretoria ?? "Outros"))];
    return { agentes, diretorias };
  };
  return { maxima: da("interna"), fazenda: da("cliente") };
}

function porNivel(catalogo: readonly MaximaAgentDefinition[]) {
  return {
    estruturais: catalogo.filter((a) => a.tier === 0),
    diretores: catalogo.filter((a) => a.tier === 1),
    especialistas: catalogo.filter((a) => a.tier === 2),
  };
}

/** Conteúdo completo de `docs/03-catalogo-agentes-e-pops.md`. */
export function renderCatalogoAgentes(
  catalogo: readonly MaximaAgentDefinition[],
  pastasDosPops: ReadonlyMap<string, string>,
): string {
  const { estruturais, diretores, especialistas } = porNivel(catalogo);
  const L: string[] = [];
  L.push("# Catálogo Hierárquico de Agentes, Diretores e POPs (Mastra Skills)", "");
  L.push(
    `> Gerado a partir de \`apps/mastra-server/src/hierarchy/catalog.ts\` (ADR-0010, ADR-0011 e ADR-0012) com \`pnpm docs:catalogo\` — não edite à mão. A hierarquia **espelha o organograma real**: Nível 0 (estrutural) → Nível 1 (**${diretores.length} Diretores de área**, que coordenam e delegam) → Nível 2 (**${especialistas.length} especialistas**, um POP cada). Total: **${catalogo.length} agentes canônicos**. Todo acesso passa pelo Ponto Único de Contato (o Max) no WhatsApp.`,
    "",
  );
  const { maxima, fazenda } = equipes(catalogo);
  L.push("## Equipes por tipo de Organização (ADR-0012)", "");
  L.push("| Equipe | Quem recebe | Agentes | Diretorias |", "|---|---|---|---|");
  L.push(`| **Máxima** | a Organização interna | ${maxima.agentes.length} | ${maxima.diretorias.join("; ")} |`);
  L.push(`| **Fazenda** (base do Modelo Fazenda) | cada Organização cliente | ${fazenda.agentes.length} | ${fazenda.diretorias.join("; ")} |`);
  L.push(
    "",
    'O Max e o Auditor estão nas duas equipes; o Arquiteto, só na Máxima. Na fazenda, o Max se apresenta como "Max, da Máxima" e só oferece as áreas da fazenda. Toda fazenda herda o **Modelo Fazenda**, mantido pela Máxima, e pode ter Ajustes próprios e Agentes Exclusivos. As seções abaixo listam o manifesto completo, Diretoria por Diretoria.',
    "",
  );
  L.push("## O que todo agente recebe (metodologia em camadas)", "");
  L.push(
    "1. **Núcleo Máxima** (igual para todos): PDCA na veia, foco na última linha, número tem origem, plano de ação com quem/o quê/quando/prioridade, organograma, balde que não transborda e governança.",
  );
  L.push(
    "2. **Identidade**: posição no organograma, missão, o que resolve, o que NÃO faz, Indicadores Sagrados, quem atende e para quem escala.",
  );
  L.push("3. **Treinamento da Organização** (Agent Studio): voz da frente, regras do balde, exemplos padrão-ouro e parâmetros.");
  L.push(
    "4. **Quem está falando**: papel, Nível de Permissão, cargo no organograma da Ficha, perfil comportamental e formato preferido.",
  );
  L.push("5. **Contexto da Organização (Ficha)**: metas e tolerâncias, organograma, estilo de comunicação e fontes do ocorrido.", "");
  L.push(
    'Todo especialista recebe ainda as ferramentas da metodologia — `consultar_ficha_organizacao`, `registrar_na_ficha`, `registrar_plano_acao`, `consultar_planos_acao`, `atualizar_acao_plano` — e a Ferramenta Determinística `avaliarDesvioMeta`. A **Cobrança Ativa** dos planos é uma rotina agendada determinística (`payload.rotina = "cobranca_plano_acao"`).',
    "",
  );
  L.push("---", "", `## Nível 0 — Estrutural (${estruturais.length} agentes)`, "", "| Agente | Nome | Escopo |", "|---|---|---|");
  for (const a of estruturais) L.push(`| \`${a.id}\` | ${esc(a.nome)} | ${esc(a.descricao)} |`);

  const grupos = new Map<string, MaximaAgentDefinition[]>();
  for (const d of diretores) {
    const grupo = d.metodologia?.diretoria ?? "Outros";
    grupos.set(grupo, [...(grupos.get(grupo) ?? []), d]);
  }
  for (const [grupo, dirs] of grupos) {
    L.push("", "---", "", `## ${grupo}`);
    for (const d of dirs) {
      const subs = especialistas.filter((s) => s.parentDirectorId === d.id);
      const pastas = [...new Set(subs.map((s) => pastasDosPops.get(s.skillIds[0] ?? "")).filter((p): p is string => !!p))];
      const onde = pastas.length > 0 ? pastas.map((p) => `\`sops/${p}/\``).join(", ") : "—";
      L.push("", `### \`${d.id}\` — ${d.nome}`, "", `${d.descricao} Área: **${d.metodologia?.area ?? "—"}**. POPs em ${onde}.`, "");
      L.push(
        "| Especialista | POP | Nível mín. | Ferramentas Determinísticas | Capacidades externas | Travas |",
        "|---|---|---|---|---|---|",
      );
      for (const s of subs) {
        const travas =
          [
            s.irreversibleActions.length ? `Aprovação Humana: ${code(s.irreversibleActions)}` : "",
            s.requiresCrossModelAudit ? "Auditoria Cross-Model" : "",
          ]
            .filter(Boolean)
            .join("; ") || "—";
        // Ferramentas Determinísticas reais do agente: as do catálogo + as globais da metodologia (ex.: avaliarDesvioMeta).
        const ferramentasDeterministicas = [...new Set([...s.deterministicToolIds, ...METODOLOGIA_DETERMINISTIC_TOOL_IDS])];
        L.push(
          `| \`${s.id}\` — ${esc(s.nome)}<br>${esc(s.descricao)} | \`${s.skillIds[0] ?? "—"}\` | ${s.minNivelPermissao} | ${code(ferramentasDeterministicas)} | ${code(s.requiredExternalCapabilities)} | ${travas} |`,
        );
      }
    }
  }
  return `${L.join("\n")}\n`;
}

/** `docs/01` com a seção 5 (catálogo resumido por área) regenerada; o resto do arquivo fica intacto. */
export function atualizarSecaoCatalogoDoc01(doc01: string, catalogo: readonly MaximaAgentDefinition[]): string {
  const ini = doc01.indexOf(INICIO_SECAO_DOC01);
  const fim = doc01.indexOf(FIM_SECAO_DOC01);
  if (ini < 0 || fim < ini) throw new Error(`docs/01: seções "${INICIO_SECAO_DOC01}" e "${FIM_SECAO_DOC01}" não encontradas.`);
  const { estruturais, diretores, especialistas } = porNivel(catalogo);
  const S: string[] = [`${INICIO_SECAO_DOC01} (${catalogo.length} agentes espelhando o organograma)`, ""];
  S.push(
    `Todos acessíveis pelo **Ponto Único de Contato** (o Max). A hierarquia espelha o organograma real da Máxima e de cada fazenda (ADR-0011): ${estruturais.length} estruturais, ${diretores.length} Diretores de área e ${especialistas.length} especialistas, cada especialista com um POP. Lista completa, com POPs, ferramentas e travas: [03-catalogo-agentes-e-pops.md](03-catalogo-agentes-e-pops.md).`,
    "",
  );
  const { maxima, fazenda } = equipes(catalogo);
  S.push(
    `Cada Organização recebe só a equipe do seu tipo (ADR-0012): a **Máxima** tem ${maxima.agentes.length} agentes (com o Arquiteto); cada **fazenda** tem ${fazenda.agentes.length}, herdados do **Modelo Fazenda** que a Máxima mantém, além dos Ajustes e Agentes Exclusivos dela.`,
    "",
  );
  S.push("| Frente | Diretor de área | Especialistas |", "|---|---|---|");
  for (const d of diretores) {
    const subs = especialistas.filter((s) => s.parentDirectorId === d.id).map((s) => `\`${s.id}\``);
    S.push(`| ${d.metodologia?.diretoria ?? "—"} | \`${d.id}\` — ${esc(d.nome)} | ${subs.join(", ")} |`);
  }
  S.push("", "---", "", "");
  return doc01.slice(0, ini) + S.join("\n") + doc01.slice(fim);
}
