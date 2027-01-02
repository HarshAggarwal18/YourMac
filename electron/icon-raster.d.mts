export interface RasterBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface RasterMeta {
  content: RasterBox | null;
  opaqueCorners: boolean;
}

export interface RasterRules {
  visible: number;
  corner: number;
  opaque: number;
}

export type RasterResult = { ok: true; png: string; srcW: number; srcH: number; meta: RasterMeta } | { ok: false; error: string };

export function analyzeRgba(data: ArrayLike<number>, width: number, height: number, visible: number, corner: number, opaque: number): RasterMeta;

export function convertInPage(
  b64: string,
  mime: string,
  size: number,
  rules: RasterRules,
  analyze?: typeof analyzeRgba,
): Promise<RasterResult>;
