const REF_WARP_FREQ = 0.0022;
const WARP_TIME = 0.00009;
const REF_WARP_STRENGTH = 75;

const REF_WAVE_FREQ_U = 0.0028;
const REF_WAVE_FREQ_V = 0.0056; // ~2:1 anisotropy
const WAVE_DRIFT_U = 0.00009;
const WAVE_DRIFT_V = 0.00005;
const WAVE_TIME = 0.00014;

export const WAVE_CONSTANTS = {
    REF_WARP_FREQ,
    WARP_TIME,
    REF_WARP_STRENGTH,
    REF_WAVE_FREQ_U,
    REF_WAVE_FREQ_V,
    WAVE_DRIFT_U,
    WAVE_DRIFT_V,
    WAVE_TIME,
} as const;

function createMulberry32(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

export const SIMPLEX_PERM = new Uint8Array(256);

(() => {
    for (let i = 0; i < 256; i++) SIMPLEX_PERM[i] = i;
    const rand = createMulberry32(0x517cc1b7);
    for (let i = 255; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        const tmp = SIMPLEX_PERM[i]!;
        SIMPLEX_PERM[i] = SIMPLEX_PERM[j]!;
        SIMPLEX_PERM[j] = tmp;
    }
})();
