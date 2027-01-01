import type { Metadata } from "next";
import { EscritorioView } from "@/components/escritorio/EscritorioView";

export const metadata: Metadata = { title: "Escritório 3D" };

export default function EscritorioPage() {
  return <EscritorioView />;
}
