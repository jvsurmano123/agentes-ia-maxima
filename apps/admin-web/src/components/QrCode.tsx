"use client";

function hashString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SIZE = 25;

function construirMatriz(payload: string): boolean[][] {
  const celulas: boolean[][] = Array.from({ length: SIZE }, () =>
    Array.from({ length: SIZE }, () => false),
  );
  const reservadas: boolean[][] = Array.from({ length: SIZE }, () =>
    Array.from({ length: SIZE }, () => false),
  );

  const marcarFinder = (ox: number, oy: number) => {
    for (let y = -1; y <= 7; y += 1) {
      for (let x = -1; x <= 7; x += 1) {
        const px = ox + x;
        const py = oy + y;
        if (px < 0 || py < 0 || px >= SIZE || py >= SIZE) continue;
        reservadas[py][px] = true;
        if (x < 0 || y < 0 || x > 6 || y > 6) {
          celulas[py][px] = false;
        } else {
          const borda = x === 0 || y === 0 || x === 6 || y === 6;
          const centro = x >= 2 && x <= 4 && y >= 2 && y <= 4;
          celulas[py][px] = borda || centro;
        }
      }
    }
  };

  marcarFinder(0, 0);
  marcarFinder(SIZE - 7, 0);
  marcarFinder(0, SIZE - 7);

  const ax = SIZE - 9;
  const ay = SIZE - 9;
  for (let y = 0; y < 5; y += 1) {
    for (let x = 0; x < 5; x += 1) {
      const px = ax + x;
      const py = ay + y;
      reservadas[py][px] = true;
      const borda = x === 0 || y === 0 || x === 4 || y === 4;
      const centro = x === 2 && y === 2;
      celulas[py][px] = borda || centro;
    }
  }

  const random = mulberry32(hashString(payload || "waha-gows-preview"));
  for (let y = 0; y < SIZE; y += 1) {
    for (let x = 0; x < SIZE; x += 1) {
      if (reservadas[y][x]) continue;
      celulas[y][x] = random() < 0.46;
    }
  }
  return celulas;
}

export function QrCode({
  value,
  sessionName,
}: {
  value: string;
  sessionName?: string;
}) {
  if (/^(data:image\/|https?:\/\/)/.test(value)) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        className="qr-image"
        src={value}
        alt={`QR Code de pareamento${sessionName ? ` da sessão ${sessionName}` : ""}`}
      />
    );
  }

  const matriz = construirMatriz(value);
  let caminho = "";
  for (let y = 0; y < SIZE; y += 1) {
    for (let x = 0; x < SIZE; x += 1) {
      if (matriz[y][x]) caminho += `M${x} ${y}h1v1h-1z`;
    }
  }

  return (
    <svg
      className="qr-svg"
      viewBox="-2 -2 29 29"
      role="img"
      aria-label={`QR Code de pareamento${sessionName ? ` da sessão ${sessionName}` : ""}`}
      shapeRendering="crispEdges"
    >
      <rect x="-2" y="-2" width="29" height="29" fill="#ffffff" />
      <path d={caminho} fill="#0D1B16" />
    </svg>
  );
}
