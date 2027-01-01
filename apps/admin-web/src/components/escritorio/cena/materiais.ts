import * as THREE from "three";
import type { Tema } from "./visual";

/** Como cada material dos móveis reage à luz. A cor muda com o tema; a forma é a mesma. */
interface Acabamento {
  cor: string;
  aspereza: number;
  metal?: number;
  luz?: number;
}

const comuns: Record<string, Acabamento> = {
  metal: { cor: "#a9afb9", aspereza: 0.32, metal: 0.85 },
  preto: { cor: "#15161a", aspereza: 0.42 },
  plastico: { cor: "#26282e", aspereza: 0.5 },
  tinta: { cor: "#ffffff", aspereza: 0.7 },
  terra: { cor: "#3a2a20", aspereza: 1 },
  folha: { cor: "#4b8f4f", aspereza: 0.55 },
  folhaClara: { cor: "#6fae5c", aspereza: 0.55 },
  folhaEscura: { cor: "#2f6a42", aspereza: 0.55 },
  tela: { cor: "#0b0d12", aspereza: 0.2 },
  ledAzul: { cor: "#4fc8ff", aspereza: 1, luz: 1.6 },
  ledRoxo: { cor: "#a07bff", aspereza: 1, luz: 1.6 },
  ledVerde: { cor: "#4fe39a", aspereza: 1, luz: 1.5 },
  ledTinta: { cor: "#ffffff", aspereza: 1, luz: 1.5 },
  ledQuente: { cor: "#ffd9a0", aspereza: 1, luz: 1.7 },
  vermelho: { cor: "#c2483e", aspereza: 0.45 },
  amarelo: { cor: "#e9b13f", aspereza: 0.6 },
  azul: { cor: "#3f6fb5", aspereza: 0.6 },
  verde: { cor: "#4f9a6c", aspereza: 0.6 },
  laranja: { cor: "#d98443", aspereza: 0.6 },
  rosa: { cor: "#d98aa6", aspereza: 0.6 },
  papelao: { cor: "#b98a5b", aspereza: 0.92 },
  fita: { cor: "#d9b98a", aspereza: 0.5 },
  agua: { cor: "#7cc0ea", aspereza: 0.12 },
  cafe: { cor: "#2e1a10", aspereza: 0.3 },
  cinza: { cor: "#8b919c", aspereza: 0.7 },
  couro: { cor: "#6b4630", aspereza: 0.5 },
};

const porTema: Record<Tema, Record<string, Acabamento>> = {
  dark: {
    branco: { cor: "#b4b2ad", aspereza: 0.5 },
    papel: { cor: "#bab7ae", aspereza: 0.9 },
    madeira: { cor: "#8a6a4f", aspereza: 0.5 },
    madeiraEscura: { cor: "#5a4232", aspereza: 0.48 },
    metalEscuro: { cor: "#2b2e35", aspereza: 0.45, metal: 0.4 },
    tecido: { cor: "#2a2d34", aspereza: 0.95 },
    tecidoClaro: { cor: "#4b505b", aspereza: 0.95 },
    vaso: { cor: "#b3b0a9", aspereza: 0.55 },
    tecla: { cor: "#4a4e59", aspereza: 0.6 },
    movel: { cor: "#33363e", aspereza: 0.62 },
    movelClaro: { cor: "#434751", aspereza: 0.55 },
  },
  light: {
    branco: { cor: "#eceae5", aspereza: 0.45 },
    papel: { cor: "#f2efe6", aspereza: 0.9 },
    madeira: { cor: "#d6ab79", aspereza: 0.5 },
    madeiraEscura: { cor: "#a87850", aspereza: 0.5 },
    metalEscuro: { cor: "#4a4e57", aspereza: 0.45, metal: 0.35 },
    tecido: { cor: "#59606d", aspereza: 0.95 },
    tecidoClaro: { cor: "#aab0bb", aspereza: 0.95 },
    vaso: { cor: "#f6f4ee", aspereza: 0.5 },
    tecla: { cor: "#d8dbe1", aspereza: 0.6 },
    movel: { cor: "#ece5d8", aspereza: 0.6 },
    movelClaro: { cor: "#fbf8f1", aspereza: 0.55 },
  },
};

const acabamento = (slot: string, tema: Tema): Acabamento =>
  porTema[tema][slot] ?? comuns[slot] ?? { cor: "#ff00ff", aspereza: 1 };
/** Partes que recebem a cor própria de cada peça (setor, caneca, boneco de brinquedo). */
const COM_TINTA = new Set(["tinta", "ledTinta"]);

/**
 * Um material só para móveis e bonecos: cor, aspereza, metal e luz própria vêm em cada vértice, e a cor da
 * peça (`instanceColor`) só pinta o que foi marcado para isso.
 */
export function materialGeral(op: { borda?: number; transparente?: boolean } = {}): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0 });
  m.onBeforeCompile = (s) => {
    s.uniforms.borda = { value: op.borda ?? 0 };
    s.vertexShader = s.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec4 acabamento;\nvarying vec3 vAcabamento;")
      .replace(
        "#include <color_vertex>",
        `vAcabamento = acabamento.xyz;
        vColor = vec4(color.rgb, 1.0);
        #ifdef USE_INSTANCING_COLOR
          vColor.rgb *= mix(vec3(1.0), instanceColor.rgb, acabamento.w);
        #endif`,
      );
    s.fragmentShader = s.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vAcabamento;\nuniform float borda;")
      .replace("#include <roughnessmap_fragment>", "float roughnessFactor = vAcabamento.x;")
      .replace("#include <metalnessmap_fragment>", "float metalnessFactor = vAcabamento.y;")
      .replace(
        "#include <emissivemap_fragment>",
        `totalEmissiveRadiance += vColor.rgb * vAcabamento.z;
        totalEmissiveRadiance += vColor.rgb * pow(1.0 - saturate(dot(normal, normalize(vViewPosition))), 3.0) * borda;`,
      );
  };
  m.customProgramCacheKey = () => "escritorio-geral";
  return m;
}

/** Troca o número do material de cada vértice pela cor e pelo acabamento do tema. */
export function vestirMovel(g: THREE.BufferGeometry, slots: readonly string[], tema: Tema): void {
  const s = g.getAttribute("slot");
  const ao = g.getAttribute("oclusao");
  const n = s.count;
  const cores = new Float32Array(n * 3);
  const acab = new Float32Array(n * 4);
  const pronto = slots.map((nome) => {
    const a = acabamento(nome, tema);
    return {
      c: new THREE.Color(a.cor),
      a: [a.aspereza, a.metal ?? 0, (a.luz ?? 0) * (tema === "light" ? 0.7 : 1), COM_TINTA.has(nome) ? 1 : 0],
    };
  });
  for (let i = 0; i < n; i += 1) {
    const p = pronto[s.getX(i)]!;
    const o = p.a[2] ? 1 : ao.getX(i);
    cores.set([p.c.r * o, p.c.g * o, p.c.b * o], i * 3);
    acab.set(p.a, i * 4);
  }
  g.deleteAttribute("slot");
  g.deleteAttribute("oclusao");
  g.setAttribute("color", new THREE.BufferAttribute(cores, 3));
  g.setAttribute("acabamento", new THREE.BufferAttribute(acab, 4));
}
