// Particle density and hand-repulsion settings per device class. Apple GPUs (M-series Macs,
// iPads, iPhones) can push far more particles than typical integrated GPUs, so they get a
// denser poster and a wider, stronger push.
export const TIERS = {
  // Apple device with 8+ cores
  ultra: {
    repelRadius: 190,
    repelStrength: 12,
    particleSpacing: [1.55, 1.15, 1.1, 1, 0.85],
    particleRadius: [0.45, 1.2]
  },
  apple: {
    repelRadius: 180,
    repelStrength: 10,
    particleSpacing: [1.7, 1.3, 1.1, 1, 0.9],
    particleRadius: [0.55, 1.4]
  },
  default: {
    repelRadius: 140,
    repelStrength: 7.5,
    particleSpacing: [2.5, 2.1, 1.9, 1.6, 1.5],
    particleRadius: [0.7, 2]
  }
};

// Largest shorter-side length (CSS px) for each `particleSpacing` entry; the last entry
// covers anything bigger.
const SPACING_BREAKPOINTS = [375, 480, 768, 1024];

function gpuRenderer() {
  const gl = document.createElement('canvas').getContext('webgl');
  if (!gl) return '';
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const renderer = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) || '' : '';
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return renderer;
}

export function detectTierName(search = typeof location !== 'undefined' ? location.search : '') {
  try {
    if (search && search.includes('tier=')) {
      const override = new URLSearchParams(search).get('tier');
      if (override && Object.hasOwn(TIERS, override)) return override;
    }
    const isMac = /Mac/.test(navigator.platform || '');
    // iPadOS reports itself as a Mac; touch support gives it away.
    const isIOS = /iPhone|iPad/.test(navigator.userAgent) || (isMac && navigator.maxTouchPoints > 1);
    if (!isIOS && !/Apple/.test(gpuRenderer())) return 'default';

    const cores = navigator.hardwareConcurrency || 4;
    return (isMac || isIOS) && cores >= 8 ? 'ultra' : 'apple';
  } catch {
    return 'default';
  }
}

export const tierName = detectTierName();
export const tier = TIERS[tierName];

/** Sampling step (in half-resolution raster pixels) between particles. */
export function particleSpacing(shorterSide, activeTier = tier) {
  const index = SPACING_BREAKPOINTS.findIndex((max) => shorterSide <= max);
  return activeTier.particleSpacing[index === -1 ? SPACING_BREAKPOINTS.length : index];
}
