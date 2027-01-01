/** O pacote não traz tipos: aqui só o que a cena usa. */
declare module "n8ao" {
  import type { Camera, Scene } from "three";
  import { Pass } from "three/examples/jsm/postprocessing/Pass.js";

  export class N8AOPass extends Pass {
    constructor(scene: Scene, camera: Camera, width: number, height: number);
    configuration: {
      aoRadius: number;
      distanceFalloff: number;
      intensity: number;
      halfRes: boolean;
      depthAwareUpsampling: boolean;
      gammaCorrection: boolean;
    };
    setQualityMode(modo: "Performance" | "Low" | "Medium" | "High" | "Ultra"): void;
  }
}
