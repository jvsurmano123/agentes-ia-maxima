import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

export interface Pose {
  x?: number;
  y?: number;
  z?: number;
  rx?: number;
  ry?: number;
  rz?: number;
  sx?: number;
  sy?: number;
  sz?: number;
}

const matriz = (p: Pose): THREE.Matrix4 =>
  new THREE.Matrix4().compose(
    new THREE.Vector3(p.x ?? 0, p.y ?? 0, p.z ?? 0),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(p.rx ?? 0, p.ry ?? 0, p.rz ?? 0, "YXZ")),
    new THREE.Vector3(p.sx ?? 1, p.sy ?? 1, p.sz ?? 1),
  );

/**
 * Junta muitas peças coloridas numa malha só. O escritório tem milhares de peças; desenhar cada uma à
 * parte travaria o navegador.
 */
export class Pecas {
  private readonly partes: THREE.BufferGeometry[] = [];
  private base = new THREE.Matrix4();

  /** As próximas peças saem nesta posição (ex.: o canto de uma mesa). */
  em(pose: Pose): this {
    this.base = matriz(pose);
    return this;
  }

  por(geometria: THREE.BufferGeometry, cor: THREE.ColorRepresentation, pose: Pose = {}): this {
    const g = geometria.index ? geometria.toNonIndexed() : geometria.clone();
    for (const nome of Object.keys(g.attributes)) if (nome !== "position" && nome !== "normal") g.deleteAttribute(nome);
    g.morphAttributes = {};
    g.applyMatrix4(this.base.clone().multiply(matriz(pose)));
    const c = new THREE.Color(cor);
    const n = g.attributes.position!.count;
    const cores = new Float32Array(n * 3);
    for (let i = 0; i < n; i += 1) cores.set([c.r, c.g, c.b], i * 3);
    g.setAttribute("color", new THREE.BufferAttribute(cores, 3));
    this.partes.push(g);
    return this;
  }

  caixa(w: number, h: number, d: number, cor: THREE.ColorRepresentation, pose: Pose = {}, raio = 0.02): this {
    const r = Math.min(raio, w / 2.1, h / 2.1, d / 2.1);
    return this.por(r > 0.004 ? new RoundedBoxGeometry(w, h, d, 2, r) : new THREE.BoxGeometry(w, h, d), cor, pose);
  }

  cilindro(raio: number, h: number, cor: THREE.ColorRepresentation, pose: Pose = {}, raioTopo = raio, lados = 20): this {
    return this.por(new THREE.CylinderGeometry(raioTopo, raio, h, lados), cor, pose);
  }

  esfera(raio: number, cor: THREE.ColorRepresentation, pose: Pose = {}, detalhe = 20): this {
    return this.por(new THREE.SphereGeometry(raio, detalhe, Math.round(detalhe * 0.7)), cor, pose);
  }

  capsula(raio: number, comprimento: number, cor: THREE.ColorRepresentation, pose: Pose = {}): this {
    return this.por(new THREE.CapsuleGeometry(raio, comprimento, 5, 14), cor, pose);
  }

  get vazio(): boolean {
    return this.partes.length === 0;
  }

  juntar(): THREE.BufferGeometry {
    const junta = mergeGeometries(this.partes, false);
    for (const p of this.partes) p.dispose();
    this.partes.length = 0;
    return junta ?? new THREE.BufferGeometry();
  }

  malha(material: THREE.Material, sombra = true): THREE.Mesh {
    const m = new THREE.Mesh(this.juntar(), material);
    m.castShadow = sombra;
    m.receiveShadow = true;
    return m;
  }
}

/** Solta da placa de vídeo tudo o que está abaixo de `raiz`, menos o que ainda é usado por outras peças. */
export function descartar(raiz: THREE.Object3D, manter: readonly unknown[] = []): void {
  raiz.traverse((o) => {
    const m = o as THREE.Mesh;
    m.geometry?.dispose();
    for (const mat of Array.isArray(m.material) ? m.material : m.material ? [m.material] : []) {
      if (manter.includes(mat)) continue;
      for (const v of Object.values(mat)) if (v instanceof THREE.Texture && !manter.includes(v)) v.dispose();
      mat.dispose();
    }
  });
}
