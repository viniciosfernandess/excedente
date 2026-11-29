import { CanvasTexture, LinearFilter, SpriteMaterial } from "three";

export interface LabelLine {
  text: string;
  color: string;
  size: number;
  weight?: number;
  mono?: boolean;
}

export interface Label {
  material: SpriteMaterial;
  /** Width / height of the rendered texture, to keep text proportions on the sprite. */
  aspect: number;
}

const PADDING = 18;

/**
 * Renders text lines to a canvas texture for a sprite. With `sizeAttenuation: false`
 * the label keeps a constant on-screen size; with `true` it lives in world space.
 */
export function createLabel(lines: LabelLine[], { panel = false, sizeAttenuation = false } = {}): Label {
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context) throw new Error("2D canvas unavailable");

  const fontOf = (line: LabelLine) =>
    `${line.weight ?? 500} ${line.size}px ${line.mono ? "'JetBrains Mono', monospace" : "'Space Grotesk', sans-serif"}`;
  const widths = lines.map((line) => {
    context.font = fontOf(line);
    return context.measureText(line.text).width;
  });
  const lineHeights = lines.map((line) => line.size * 1.3);
  canvas.width = Math.ceil(Math.max(...widths) + PADDING * 2);
  canvas.height = Math.ceil(lineHeights.reduce((a, b) => a + b, 0) + PADDING * 2);

  if (panel) {
    context.fillStyle = "rgba(10, 34, 70, 0.72)";
    context.strokeStyle = "rgba(120, 235, 255, 0.85)";
    context.lineWidth = 3;
    context.beginPath();
    context.roundRect(1.5, 1.5, canvas.width - 3, canvas.height - 3, 16);
    context.fill();
    context.stroke();
  }

  let y = PADDING;
  lines.forEach((line, i) => {
    context.font = fontOf(line);
    context.fillStyle = line.color;
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.shadowColor = line.color;
    context.shadowBlur = 12;
    context.fillText(line.text, canvas.width / 2, y + lineHeights[i]! / 2);
    y += lineHeights[i]!;
  });

  const texture = new CanvasTexture(canvas);
  texture.minFilter = LinearFilter;
  const material = new SpriteMaterial({ map: texture, transparent: true, depthWrite: false, depthTest: false, sizeAttenuation });
  return { material, aspect: canvas.width / canvas.height };
}

export function disposeLabel(label: Label): void {
  label.material.map?.dispose();
  label.material.dispose();
}
