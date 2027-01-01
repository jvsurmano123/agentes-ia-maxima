/** Caminho a pé pelo escritório: A* numa malha, depois esticado para não andar em zigue-zague. */
import type { Planta, Ponto } from "./planta";
import { obstaculos } from "./planta";

const CELULA = 0.3;
const FOLGA = 0.16;

export interface Malha {
  colunas: number;
  linhas: number;
  origem: Ponto;
  bloqueada: Uint8Array;
}

export function criarMalha(planta: Planta): Malha {
  const colunas = Math.ceil(planta.largura / CELULA);
  const linhas = Math.ceil(planta.profundidade / CELULA);
  const origem = { x: -planta.largura / 2, z: -planta.profundidade / 2 };
  const bloqueada = new Uint8Array(colunas * linhas);
  const obst = obstaculos(planta);
  for (let l = 0; l < linhas; l += 1) {
    for (let c = 0; c < colunas; c += 1) {
      const x = origem.x + (c + 0.5) * CELULA;
      const z = origem.z + (l + 0.5) * CELULA;
      const borda = c < 1 || l < 1 || c >= colunas - 1 || l >= linhas - 1;
      if (borda || obst.some((o) => Math.abs(x - o.x) < o.w / 2 + FOLGA && Math.abs(z - o.z) < o.d / 2 + FOLGA))
        bloqueada[l * colunas + c] = 1;
    }
  }
  return { colunas, linhas, origem, bloqueada };
}

const limitar = (v: number, max: number) => Math.min(Math.max(v, 0), max);
const celulaDe = (m: Malha, p: Ponto): number =>
  limitar(Math.floor((p.z - m.origem.z) / CELULA), m.linhas - 1) * m.colunas +
  limitar(Math.floor((p.x - m.origem.x) / CELULA), m.colunas - 1);
const centroDe = (m: Malha, i: number): Ponto => ({
  x: m.origem.x + ((i % m.colunas) + 0.5) * CELULA,
  z: m.origem.z + (Math.floor(i / m.colunas) + 0.5) * CELULA,
});

/** Célula livre mais próxima (o destino pode cair na folga de um móvel). */
function livreMaisPerto(m: Malha, i: number): number {
  if (!m.bloqueada[i]) return i;
  const c0 = i % m.colunas;
  const l0 = Math.floor(i / m.colunas);
  for (let r = 1; r < 12; r += 1) {
    let achada = -1;
    let menor = Infinity;
    for (let dl = -r; dl <= r; dl += 1) {
      for (let dc = -r; dc <= r; dc += 1) {
        const c = c0 + dc;
        const l = l0 + dl;
        if (c < 0 || l < 0 || c >= m.colunas || l >= m.linhas || m.bloqueada[l * m.colunas + c]) continue;
        const d = dc * dc + dl * dl;
        if (d < menor) {
          menor = d;
          achada = l * m.colunas + c;
        }
      }
    }
    if (achada >= 0) return achada;
  }
  return i;
}

function visaoLivre(m: Malha, a: Ponto, b: Ponto): boolean {
  const passos = Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / (CELULA / 3));
  for (let i = 1; i < passos; i += 1) {
    const t = i / passos;
    if (m.bloqueada[celulaDe(m, { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t })]) return false;
  }
  return true;
}

/** Pontos de `de` até `ate`, sem repetir o primeiro. Sem passagem, devolve `null`. */
export function acharCaminho(m: Malha, de: Ponto, ate: Ponto): Ponto[] | null {
  const inicio = livreMaisPerto(m, celulaDe(m, de));
  const fim = livreMaisPerto(m, celulaDe(m, ate));
  const total = m.colunas * m.linhas;
  const custo = new Float32Array(total).fill(Infinity);
  const veioDe = new Int32Array(total).fill(-1);
  const fechada = new Uint8Array(total);
  const alvo = { c: fim % m.colunas, l: Math.floor(fim / m.colunas) };
  const estimar = (i: number) => {
    const dc = Math.abs((i % m.colunas) - alvo.c);
    const dl = Math.abs(Math.floor(i / m.colunas) - alvo.l);
    return Math.max(dc, dl) + 0.414 * Math.min(dc, dl);
  };
  const heap: Array<[number, number]> = [[estimar(inicio), inicio]];
  const subir = (item: [number, number]) => {
    heap.push(item);
    let i = heap.length - 1;
    while (i > 0) {
      const pai = (i - 1) >> 1;
      if (heap[pai]![0] <= heap[i]![0]) break;
      [heap[pai], heap[i]] = [heap[i]!, heap[pai]!];
      i = pai;
    }
  };
  const tirar = (): number => {
    const topo = heap[0]![1];
    const ultimo = heap.pop()!;
    if (heap.length) {
      heap[0] = ultimo;
      let i = 0;
      for (;;) {
        const e = 2 * i + 1;
        let menor = i;
        if (e < heap.length && heap[e]![0] < heap[menor]![0]) menor = e;
        if (e + 1 < heap.length && heap[e + 1]![0] < heap[menor]![0]) menor = e + 1;
        if (menor === i) break;
        [heap[menor], heap[i]] = [heap[i]!, heap[menor]!];
        i = menor;
      }
    }
    return topo;
  };
  custo[inicio] = 0;
  while (heap.length) {
    const i = tirar();
    if (i === fim) break;
    if (fechada[i]) continue;
    fechada[i] = 1;
    const c = i % m.colunas;
    const l = Math.floor(i / m.colunas);
    for (let dl = -1; dl <= 1; dl += 1) {
      for (let dc = -1; dc <= 1; dc += 1) {
        if (!dl && !dc) continue;
        const nc = c + dc;
        const nl = l + dl;
        if (nc < 0 || nl < 0 || nc >= m.colunas || nl >= m.linhas) continue;
        const n = nl * m.colunas + nc;
        if (m.bloqueada[n] || fechada[n]) continue;
        // Na diagonal, não corta quina de móvel.
        if (dl && dc && (m.bloqueada[l * m.colunas + nc] || m.bloqueada[nl * m.colunas + c])) continue;
        const novo = custo[i]! + (dl && dc ? 1.414 : 1);
        if (novo < custo[n]!) {
          custo[n] = novo;
          veioDe[n] = i;
          subir([novo + estimar(n), n]);
        }
      }
    }
  }
  if (inicio !== fim && veioDe[fim] === -1) return null;
  const bruto: Ponto[] = [];
  for (let i = fim; i !== -1; i = veioDe[i]!) bruto.unshift(centroDe(m, i));
  const esticado: Ponto[] = [];
  let atual = bruto[0]!;
  for (let i = 1; i < bruto.length; i += 1) {
    if (i + 1 < bruto.length && visaoLivre(m, atual, bruto[i + 1]!)) continue;
    esticado.push(bruto[i]!);
    atual = bruto[i]!;
  }
  // O último passo vai ao ponto pedido, mesmo dentro da folga.
  return [...esticado, { ...ate }];
}
