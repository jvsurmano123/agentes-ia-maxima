import * as THREE from "three";
import { type GLTF, GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

/**
 * Formas esculpidas em `arte/escritorio` e servidas como arquivo. São baixadas uma vez por visita; se a
 * internet falhar, a próxima abertura da tela tenta de novo.
 */
export interface Acervo {
  bonecos: ReadonlyMap<string, THREE.BufferGeometry>;
  ossos: ReadonlyArray<{ nome: string; pai: string | null; em: THREE.Vector3 }>;
  moveis: ReadonlyMap<string, THREE.BufferGeometry>;
  /** Nome do material de cada número guardado nos vértices dos móveis. */
  materiais: readonly string[];
}

let pronto: Promise<Acervo> | null = null;

export function carregarAcervo(pasta = "/escritorio"): Promise<Acervo> {
  pronto ??= Promise.all([ler(`${pasta}/bonecos.glb.gz`), ler(`${pasta}/moveis.glb.gz`)]).then(
    ([b, m]) => {
      const ossos = b.scene.userData.ossos as Array<{ nome: string; pai: string | null; em: [number, number, number] }>;
      return {
        bonecos: formas(b.scene),
        ossos: ossos.map((o) => ({ ...o, em: new THREE.Vector3(...o.em) })),
        moveis: formas(m.scene),
        materiais: m.scene.userData.materiais as string[],
      };
    },
    (erro) => {
      pronto = null;
      throw erro;
    },
  );
  return pronto;
}

/** O arquivo vai comprimido (menos da metade do tamanho); se o servidor já abriu no caminho, usa como veio. */
async function ler(url: string): Promise<GLTF> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  let dados = await r.arrayBuffer();
  const [a, b] = new Uint8Array(dados, 0, 2);
  if (a === 0x1f && b === 0x8b)
    dados = await new Response(new Blob([dados]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
  return new GLTFLoader().parseAsync(dados, "");
}

function formas(cena: THREE.Object3D): Map<string, THREE.BufferGeometry> {
  const r = new Map<string, THREE.BufferGeometry>();
  cena.updateMatrixWorld(true);
  cena.traverse((o) => {
    if (o instanceof THREE.Mesh) r.set(o.name, emMetros(o.geometry, o.matrixWorld));
  });
  return r;
}

const NOMES: ReadonlyArray<[no: string, aqui: string, n: number]> = [
  ["position", "position", 3],
  ["normal", "normal", 3],
  ["color", "oclusao", 1],
  ["_slot", "slot", 1],
  ["uv", "uv", 2],
  ["skinIndex", "skinIndex", 4],
  ["skinWeight", "skinWeight", 4],
];

/** O arquivo guarda inteiros pequenos; aqui voltam a metros, para as peças poderem ser unidas. */
function emMetros(g: THREE.BufferGeometry, m: THREE.Matrix4): THREE.BufferGeometry {
  const r = new THREE.BufferGeometry();
  for (const [no, aqui, n] of NOMES) {
    if (!g.hasAttribute(no)) continue;
    const a = g.getAttribute(no);
    const s = aqui === "skinIndex" ? new Uint16Array(a.count * n) : new Float32Array(a.count * n);
    for (let i = 0; i < a.count; i += 1) for (let k = 0; k < n; k += 1) s[i * n + k] = a.getComponent(i, k);
    r.setAttribute(aqui, new THREE.BufferAttribute(s, n));
  }
  r.setIndex(g.getIndex());
  r.applyMatrix4(m);
  return r;
}
