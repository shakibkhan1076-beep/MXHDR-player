import type { HdrSettings, ResolvedPerformanceTier } from '../types/player';

interface HdrFilterDefsProps {
  hdr: HdrSettings;
  performanceTier?: ResolvedPerformanceTier;
}

/**
 * Generates a smooth, monotonic 33-point filmic HDR tone-mapping curve.
 * - Lifts dark shadow detail cleanly without crushing blacks or darkening midtones.
 * - Applies a gentle S-curve micro-punch for perceived depth.
 * - Rolls off highlights smoothly (Reinhard-inspired knee) so bright skies keep detail.
 */
function buildToneCurveTable(shadowLift: number, highlights: number, intensity: number): string {
  const k = Math.max(0, Math.min(1, intensity / 100));
  const lift = (shadowLift / 100) * 0.24 * k;
  const hi = (highlights / 100) * 0.18 * k;

  const samples = 33;
  const values: number[] = [];

  for (let i = 0; i < samples; i++) {
    const x = i / (samples - 1);

    // Shadow lift peaks smoothly in darks (x ≈ 0.18..0.38) and stays zero at black/white anchors
    const shadowCurve = lift * Math.sin(x * Math.PI) * Math.pow(1 - x, 1.55);

    // Gentle S-curve midtone depth without darkening low-midtones below their native brightness
    const punch = 0.08 * k * Math.sin(x * 2 * Math.PI) * -0.5;
    const positiveMidLift = 0.03 * k * Math.sin(x * Math.PI);

    // Smooth highlight roll-off above x > 0.68 to add dynamic range without clipping to white
    const highlightLift = hi * Math.pow(x, 1.5) * (1 - Math.pow(x, 2.8) * 0.45);

    let y = x + shadowCurve + positiveMidLift + punch * Math.max(0, x - 0.15) + highlightLift * 0.42;

    // Preserve monotonic ordering so gradients never band or invert
    const prev = values.length > 0 ? values[values.length - 1] : 0;
    y = Math.max(prev, Math.max(0, Math.min(1, y)));
    values.push(y);
  }

  return values.map((v) => v.toFixed(4)).join(' ');
}

/**
 * Rec.709 luminance-preserving saturation/vibrance color matrix.
 * Enhances muted tones and keeps natural skin balance better than flat RGB scaling.
 */
function buildVibranceMatrix(vibrance: number, intensity: number): string {
  const k = Math.max(0, Math.min(1, intensity / 100));
  const s = 1 + (vibrance / 100) * 0.42 * k;
  const inv = 1 - s;
  const rW = 0.2126 * inv;
  const gW = 0.7152 * inv;
  const bW = 0.0722 * inv;

  return [
    `${(rW + s).toFixed(4)} ${gW.toFixed(4)} ${bW.toFixed(4)} 0 0`,
    `${rW.toFixed(4)} ${(gW + s).toFixed(4)} ${bW.toFixed(4)} 0 0`,
    `${rW.toFixed(4)} ${gW.toFixed(4)} ${(bW + s).toFixed(4)} 0 0`,
    `0 0 0 1 0`,
  ].join(' ');
}

export function HdrFilterDefs({ hdr, performanceTier = 'balanced' }: HdrFilterDefsProps) {
  // On Lite (low-end device) mode, skip SVG pixel shader and use zero-cost GPU CSS HDR filters in VideoTheater
  if (hdr.mode === 'off' || hdr.intensity <= 0 || performanceTier === 'lite') return null;

  const k = Math.max(0, Math.min(1, hdr.intensity / 100));
  const table = buildToneCurveTable(hdr.shadowLift, hdr.highlights, hdr.intensity);
  const colorMatrix = buildVibranceMatrix(hdr.vibrance, hdr.intensity);

  // Subtle, halo-free 3x3 clarity convolution enabled only above threshold on Balanced/Ultra
  const useClarityKernel = hdr.clarity > 5;
  const maxEdge = performanceTier === 'ultra' ? 0.14 : 0.10;
  const edge = -maxEdge * (hdr.clarity / 100) * k;
  const center = 1 - edge * 4;
  const kernel = `0 ${edge.toFixed(4)} 0 ${edge.toFixed(4)} ${center.toFixed(4)} ${edge.toFixed(4)} 0 ${edge.toFixed(4)} 0`;

  return (
    <svg width="0" height="0" aria-hidden="true" className="absolute pointer-events-none">
      <defs>
        <filter id="clearframe-hdr-filter" colorInterpolationFilters="sRGB">
          <feComponentTransfer result="toned">
            <feFuncR type="table" tableValues={table} />
            <feFuncG type="table" tableValues={table} />
            <feFuncB type="table" tableValues={table} />
          </feComponentTransfer>
          <feColorMatrix
            in="toned"
            type="matrix"
            values={colorMatrix}
            result="vivid"
          />
          {useClarityKernel && (
            <feConvolveMatrix
              in="vivid"
              order="3 3"
              preserveAlpha="true"
              edgeMode="duplicate"
              kernelMatrix={kernel}
            />
          )}
        </filter>
      </defs>
    </svg>
  );
}
