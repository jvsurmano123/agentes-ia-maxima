import type { Lugar } from "../../../lib/escritorio/planta";
import { hashUnitario } from "../../../lib/mapa-hierarquia";
import { sorteio } from "./visual";

/** Uma peça vestida: qual forma, que cor e que acabamento. */
export interface Vestida {
  peca: string;
  cor: string;
  /** 0 = espelho, 1 = fosco. */
  aspereza: number;
  /** Brilho próprio (olho de robô, luz do traje). */
  luz?: number;
}

const PELES = ["#f2c6a2", "#e9b48d", "#d39a72", "#a86f4a", "#7a4c33", "#f7d6bb"];
const CABELOS = ["#2b211d", "#4a3024", "#73462b", "#a8703f", "#dcb15f", "#8f9199", "#6f2e20", "#1d1e23", "#3b2a24"];
const ROUPAS = [
  "#4a78b8",
  "#b9564b",
  "#4c8f6b",
  "#d79b42",
  "#7864ad",
  "#3f97a8",
  "#b3b7bf",
  "#4a5160",
  "#bb7391",
  "#87694f",
  "#cfc8ba",
];
const TERNOS = ["#2f3440", "#3b3f4a", "#4a3d36", "#26334a", "#343a35"];
const CALCAS = ["#2f3d59", "#33373f", "#465b82", "#5a4a3c", "#26282e"];
const TENIS = ["#c6c8cd", "#3a3d45", "#b9564b", "#4a78b8", "#8b6a4d"];
const GRAVATAS = ["#a8433c", "#35548c", "#3f7d5c", "#8a6a2f"];

const CURTOS = ["cabelo_lado", "cabelo_baguncado", "cabelo_espetado", "cabelo_cacheado", "cabelo_raspado"] as const;
const COMPRIDOS = ["cabelo_chanel", "cabelo_longo", "cabelo_coque", "cabelo_rabo"] as const;

/** A aparência sai do id do agente: é sempre a mesma pessoa, em qualquer navegador. */
export function vestir(l: Pick<Lugar, "agenteId" | "papel">): Vestida[] {
  const r = sorteio(hashUnitario(`${l.agenteId}:rosto`));
  for (let i = 0; i < 3; i += 1) r();
  const um = <T>(lista: readonly T[]): T => lista[Math.floor(r() * lista.length) % lista.length] as T;
  const pele = um(PELES);
  const cabelo = um(CABELOS);
  const roupa = um(ROUPAS);
  const calca = um(CALCAS);
  const tenis = um(TENIS);
  const comprido = r() < 0.45;
  const penteado: string = comprido ? um(COMPRIDOS) : um(CURTOS);
  const oculos = r() < 0.32;
  const fone = r() < 0.3;
  const barba = !comprido && r() < 0.3;
  const cabeca = r();
  const tipo = r();
  const bicho = r();
  const blusa = r();

  if (l.papel === "max") return astronauta("#a9afc0", "#6f7bea", "#a9b4ff");
  if (l.papel === "especialista") {
    if (tipo < 0.1) return astronauta("#a8adb8", "#8b93a1", "#62e0ff");
    if (tipo < 0.17) return lata(um(["#8f97a3", "#6d7f95", "#a08c74"]));
    if (tipo < 0.25) {
      const [peca, cor, claro] =
        bicho < 0.34
          ? ["urso", "#8a5f40", "#d6b28c"]
          : bicho < 0.67
            ? ["coelho", "#efb3c6", "#fbe3ea"]
            : ["gato", "#c9c5be", "#d99aa6"];
      return [
        { peca: `${peca}_cabeca`, cor, aspereza: 0.72 },
        { peca: `${peca}_claro`, cor: claro, aspereza: 0.75 },
        { peca: "focinho", cor: "#33231f", aspereza: 0.3 },
        { peca: "maos_manga", cor, aspereza: 0.72 },
        ...olhar("#16110f", 1),
        ...roupaDeCima(blusa < 0.5 ? "moletom" : "sueter", roupa),
        ...embaixo(calca, tenis),
      ];
    }
  }

  const v: Vestida[] = [
    { peca: "cabeca", cor: pele, aspereza: 0.5 },
    { peca: l.papel === "especialista" && blusa < 0.34 ? "maos" : "maos_manga", cor: pele, aspereza: 0.52 },
    { peca: "sobrancelhas", cor: escurecer(cabelo, 0.8), aspereza: 0.6 },
    { peca: "boca", cor: escurecer(pele, 0.45), aspereza: 0.5 },
    { peca: "bochechas", cor: corar(pele), aspereza: 0.55 },
    ...olhar("#17110f"),
  ];
  const fio = (peca: string) => v.push({ peca, cor: cabelo, aspereza: 0.42 });
  if (l.papel === "auditor") {
    fio("cabelo_base");
    v.push(
      { peca: "chapeu", cor: "#8b7a66", aspereza: 0.82 },
      { peca: "chapeu_fita", cor: "#332c27", aspereza: 0.6 },
      { peca: "oculos", cor: "#17181b", aspereza: 0.2 },
    );
    return [...v, ...terno("#4b4238", "#35548c"), ...embaixo("#39332d", "#4a3528")];
  }
  if (l.papel === "arquiteto") {
    fio("cabelo_base");
    v.push({ peca: "capacete", cor: "#f3b92f", aspereza: 0.28 });
    return [...v, ...roupaDeCima("camisa", "#c9d6e6"), ...embaixo("#4f5d78", "#8b6a4d")];
  }
  const chapelaria = l.papel === "especialista" && !comprido;
  if (chapelaria && cabeca < 0.16) {
    fio("cabelo_base");
    v.push({ peca: "bone", cor: um(ROUPAS), aspereza: 0.78 });
  } else if (chapelaria && cabeca < 0.24) {
    fio("cabelo_base");
    v.push({ peca: "chapeu", cor: "#a99074", aspereza: 0.85 }, { peca: "chapeu_fita", cor: "#4a382b", aspereza: 0.6 });
  } else {
    fio(penteado);
    if (fone && penteado !== "cabelo_coque" && penteado !== "cabelo_espetado") {
      const claro = r() < 0.35;
      v.push(
        { peca: "fone_arco", cor: claro ? "#dfe2e8" : "#24262c", aspereza: 0.35 },
        { peca: "fone_almofada", cor: claro ? "#7b63b8" : "#4a4e58", aspereza: 0.6 },
      );
      if (r() < 0.5) v.push({ peca: "fone_mic", cor: "#1d1f24", aspereza: 0.4 });
    }
  }
  if (barba) v.push({ peca: "barba", cor: escurecer(cabelo, 0.92), aspereza: 0.55 });
  if (oculos) v.push({ peca: "oculos", cor: um(["#17181b", "#17181b", "#5a3a28"]), aspereza: 0.2 });
  if (l.papel === "diretor") return [...v, ...terno(um(TERNOS), um(GRAVATAS)), ...embaixo("#272a31", "#2a211c")];
  return [
    ...v,
    ...roupaDeCima(blusa < 0.34 ? "camiseta" : blusa < 0.6 ? "sueter" : blusa < 0.84 ? "moletom" : "camisa", roupa),
    ...embaixo(calca, tenis),
  ];
}

function olhar(cor: string, brilho = 1): Vestida[] {
  return [
    { peca: "olhos", cor, aspereza: 0.08 },
    { peca: "brilhos", cor: "#ffffff", aspereza: 0.2, luz: 0.55 * brilho },
  ];
}
function roupaDeCima(tipo: "camiseta" | "sueter" | "moletom" | "camisa", cor: string): Vestida[] {
  const v: Vestida[] = [{ peca: `topo_${tipo}`, cor, aspereza: 0.86 }];
  if (tipo === "moletom") v.push({ peca: "cordoes", cor: "#e9e6df", aspereza: 0.8 });
  return v;
}
function terno(cor: string, gravata: string): Vestida[] {
  return [
    { peca: "topo_terno", cor, aspereza: 0.8 },
    { peca: "peito_camisa", cor: "#c4c8ce", aspereza: 0.8 },
    { peca: "gravata", cor: gravata, aspereza: 0.55 },
    { peca: "botoes", cor: "#15161a", aspereza: 0.3 },
  ];
}
function embaixo(calca: string, tenis: string): Vestida[] {
  return [
    { peca: "calca", cor: calca, aspereza: 0.88 },
    { peca: "tenis", cor: tenis, aspereza: 0.55 },
    { peca: "sola", cor: "#c3c1bb", aspereza: 0.6 },
  ];
}
function astronauta(casco: string, junta: string, olhos: string): Vestida[] {
  return [
    { peca: "robo_casco", cor: casco, aspereza: 0.24 },
    { peca: "robo_visor", cor: "#07090f", aspereza: 0.06 },
    { peca: "robo_olhos", cor: olhos, aspereza: 0.3, luz: 1.6 },
    { peca: "robo_detalhe", cor: junta, aspereza: 0.35 },
    { peca: "robo_antena", cor: junta, aspereza: 0.35 },
    { peca: "robo_traje", cor: casco, aspereza: 0.5 },
    { peca: "robo_botas", cor: junta, aspereza: 0.45 },
    { peca: "robo_luvas", cor: junta, aspereza: 0.5 },
    { peca: "robo_mochila", cor: escurecer(casco, 0.82), aspereza: 0.4 },
    { peca: "robo_painel", cor: "#2b303c", aspereza: 0.35 },
    { peca: "robo_luzes", cor: olhos, aspereza: 0.4, luz: 1.1 },
  ];
}
function lata(cor: string): Vestida[] {
  return [
    { peca: "lata_cabeca", cor, aspereza: 0.34 },
    { peca: "lata_visor", cor: "#0a0c12", aspereza: 0.08 },
    { peca: "lata_olhos", cor: "#62e0ff", aspereza: 0.3, luz: 1.5 },
    { peca: "lata_antenas", cor: "#e07b4a", aspereza: 0.35 },
    { peca: "robo_traje", cor, aspereza: 0.4 },
    { peca: "robo_botas", cor: escurecer(cor, 0.6), aspereza: 0.4 },
    { peca: "robo_luvas", cor: escurecer(cor, 0.6), aspereza: 0.45 },
    { peca: "robo_painel", cor: "#262a33", aspereza: 0.35 },
    { peca: "robo_luzes", cor: "#ffb454", aspereza: 0.4, luz: 1.1 },
  ];
}

const canais = (hex: string) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
const juntar = (c: number[]) =>
  `#${c
    .map((x) =>
      Math.round(Math.min(255, Math.max(0, x)))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
const escurecer = (hex: string, f: number) => juntar(canais(hex).map((c) => c * f));
const corar = (pele: string) => {
  const [r = 0, g = 0, b = 0] = canais(pele);
  return juntar([r * 0.98 + 4, g * 0.78, b * 0.76]);
};
