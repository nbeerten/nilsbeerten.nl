/**
 * Hexagonal Liquid Heightmap Star Mesh Renderer.
 *
 * Renders a world-anchored hexagonal (staggered) 4-pointed star lattice deformed by an
 * omnidirectional, 2-octave 3D Simplex noise liquid heightmap z = H(u, v, t).
 * Each star is displaced along the local surface gradient (dz/du, dz/dv) and
 * shaded with height-modulated opacity and radius.
 *
 * Uses a single shared offscreen WebGL2 context (heightfield + field +
 * single-vertex gl.POINTS star pipeline) for minimal CPU and GPU overhead.
 */

import {
    getSharedWebGLRenderer,
    shrinkSharedWebGLRenderer,
    type WebGLRendererState,
} from "./webgl";
import { WAVE_CONSTANTS } from "./noise";

export interface NeuralMeshOptions {
    scaleHeight?: number | undefined;
}

interface ActiveInstance {
    canvas: HTMLCanvasElement;
    ctx: CanvasRenderingContext2D;
    hostEl: HTMLElement;
    scaleHeight?: number | undefined;
    width: number;
    height: number;
    offsetLeft: number;
    inkRgba: [number, number, number, number];
    colorDirty: boolean;
    isVisible: boolean;
    needsImmediateRender: boolean;
    resizeObserver: ResizeObserver;
}

const REF_WAVELENGTH = 400;
const REF_SPACING = 5.5;
const REF_SLOPE_STRENGTH = 240;

const {
    REF_WARP_FREQ,
    WARP_TIME,
    REF_WARP_STRENGTH,
    REF_WAVE_FREQ_U,
    REF_WAVE_FREQ_V,
    WAVE_DRIFT_U,
    WAVE_DRIFT_V,
    WAVE_TIME,
} = WAVE_CONSTANTS;

const LATTICE_ANGLE = (18 * Math.PI) / 180;
const COS_L = Math.cos(LATTICE_ANGLE);
const SIN_L = Math.sin(LATTICE_ANGLE);

function lerp(a: number, b: number, t: number): number {
    return a + (b - a) * t;
}

const FRAME_INTERVAL_MS = 1000 / 30;
const STAR_RADIUS_SCALE = 1.5;

const activeInstances = new Set<ActiveInstance>();
const hostToInstance = new WeakMap<HTMLElement, ActiveInstance>();
let rafId: number | null = null;
let startTime = 0;
let lastRenderTime = 0;

let intersectionObserver: IntersectionObserver | null = null;
let themeObserver: MutationObserver | null = null;
let reducedMotionQuery: MediaQueryList | null = null;
let prefersReducedMotion = false;
let visibilityListenerAttached = false;

// Shared 1x1 canvas for parsing any CSS color string (including color-mix / oklch) to RGBA
let colorParserCtx: CanvasRenderingContext2D | null = null;

function parseCssColorToRgba(cssColor: string): [number, number, number, number] {
    if (!colorParserCtx) {
        const c = document.createElement("canvas");
        c.width = 1;
        c.height = 1;
        colorParserCtx = c.getContext("2d", { willReadFrequently: true });
    }
    if (!colorParserCtx) {
        return [0.62, 0.66, 0.69, 1];
    }
    colorParserCtx.clearRect(0, 0, 1, 1);
    colorParserCtx.fillStyle = "#9ea8b0";
    colorParserCtx.fillStyle = cssColor;
    colorParserCtx.fillRect(0, 0, 1, 1);
    const data = colorParserCtx.getImageData(0, 0, 1, 1).data;
    return [
        (data[0] ?? 158) / 255,
        (data[1] ?? 168) / 255,
        (data[2] ?? 176) / 255,
        (data[3] ?? 255) / 255,
    ];
}

// ============================================================================
// Shared Observers & Loop
// ============================================================================

function hasVisibleActiveInstance(): boolean {
    for (const inst of activeInstances) {
        if (inst.isVisible) return true;
    }
    return false;
}

function stopLoop() {
    if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
    }
}

function ensureLoopRunning() {
    if (
        rafId === null &&
        activeInstances.size > 0 &&
        !document.hidden &&
        hasVisibleActiveInstance()
    ) {
        rafId = requestAnimationFrame(renderFrame);
    }
}

function handleVisibilityChange() {
    if (document.hidden) {
        stopLoop();
    } else {
        lastRenderTime = 0;
        ensureLoopRunning();
    }
}

function handleReducedMotionChange(event: MediaQueryListEvent) {
    prefersReducedMotion = event.matches;
    if (!prefersReducedMotion) {
        ensureLoopRunning();
    }
}

function ensureSharedObservers() {
    if (!intersectionObserver && typeof IntersectionObserver !== "undefined") {
        intersectionObserver = new IntersectionObserver(
            (entries) => {
                let becameVisible = false;
                for (const entry of entries) {
                    const inst = hostToInstance.get(entry.target as HTMLElement);
                    if (!inst) continue;
                    const wasVisible = inst.isVisible;
                    inst.isVisible = entry.isIntersecting;
                    if (inst.isVisible && !wasVisible) {
                        inst.needsImmediateRender = true;
                        becameVisible = true;
                    }
                }
                if (becameVisible) {
                    ensureLoopRunning();
                }
            },
            { rootMargin: "100px" }
        );
    }

    if (!themeObserver && typeof MutationObserver !== "undefined") {
        themeObserver = new MutationObserver(() => {
            for (const inst of activeInstances) {
                inst.colorDirty = true;
                inst.needsImmediateRender = true;
            }
            ensureLoopRunning();
        });
        themeObserver.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ["class", "style", "data-theme"],
        });
    }

    if (!reducedMotionQuery && typeof window.matchMedia === "function") {
        reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
        prefersReducedMotion = reducedMotionQuery.matches;
        reducedMotionQuery.addEventListener("change", handleReducedMotionChange);
    }

    if (!visibilityListenerAttached) {
        document.addEventListener("visibilitychange", handleVisibilityChange);
        visibilityListenerAttached = true;
    }
}

function cleanupSharedObserversIfIdle() {
    if (activeInstances.size > 0) return;

    stopLoop();
    startTime = 0;
    lastRenderTime = 0;

    if (intersectionObserver) {
        intersectionObserver.disconnect();
        intersectionObserver = null;
    }
    if (themeObserver) {
        themeObserver.disconnect();
        themeObserver = null;
    }
    if (reducedMotionQuery) {
        reducedMotionQuery.removeEventListener("change", handleReducedMotionChange);
        reducedMotionQuery = null;
        prefersReducedMotion = false;
    }
    if (visibilityListenerAttached) {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
        visibilityListenerAttached = false;
    }

    shrinkSharedWebGLRenderer();
}

// ============================================================================
// Rendering
// ============================================================================

function renderInstanceWebGL(
    renderer: WebGLRendererState,
    inst: ActiveInstance,
    t: number,
    dpr: number,
    targetW: number,
    targetH: number
) {
    const { gl, canvas: glCanvas } = renderer;
    const { width: w, height: h } = inst;

    const scaleH = inst.scaleHeight ?? h;
    const s = Math.max(0, Math.min(1, (scaleH - 32) / 140));
    const wavelength = lerp(105, REF_WAVELENGTH, s);
    const freqScale = REF_WAVELENGTH / wavelength;
    const waveFreqU = REF_WAVE_FREQ_U * freqScale;
    const waveFreqV = REF_WAVE_FREQ_V * freqScale;
    const warpFreq = REF_WARP_FREQ * freqScale;
    const warpStrength = REF_WARP_STRENGTH / freqScale;

    const spacing = lerp(4.0, REF_SPACING, s);
    const rowHeight = spacing * (Math.sqrt(3) / 2);
    const maxDisp = 0.42 * spacing;
    const slopeStrength = (REF_SLOPE_STRENGTH / freqScale) * (spacing / REF_SPACING);

    const alphaMin = lerp(0.22, 0.12, s);
    const alphaMax = lerp(0.76, 0.65, s);
    const baseRadiusCenter = lerp(0.9, 0.88, s);
    const baseRadiusJitter = lerp(0.09, 0.1, s);
    const crestPower = lerp(0.9, 1.15, s);
    const radiusMinScale = lerp(0.84, 0.78, s);
    const radiusRangeScale = lerp(0.38, 0.44, s);

    const worldOffsetX = inst.offsetLeft;
    const margin = maxDisp + 3;

    const cellSize = Math.max(8, Math.min(16, wavelength / 24));
    const invCellSize = 1 / cellSize;
    const gridOriginU = worldOffsetX - margin - 2 * cellSize;
    const gridOriginV = -margin - 2 * cellSize;
    const gridCols = Math.ceil((w + 2 * margin) * invCellSize) + 5;
    const gridRows = Math.ceil((h + 2 * margin) * invCellSize) + 5;

    const x0 = worldOffsetX - margin;
    const x1 = worldOffsetX + w + margin;
    const y0 = -margin;
    const y1 = h + margin;

    const lu00 = x0 * COS_L + y0 * SIN_L;
    const lv00 = -x0 * SIN_L + y0 * COS_L;
    const lu10 = x1 * COS_L + y0 * SIN_L;
    const lv10 = -x1 * SIN_L + y0 * COS_L;
    const lu01 = x0 * COS_L + y1 * SIN_L;
    const lv01 = -x0 * SIN_L + y1 * COS_L;
    const lu11 = x1 * COS_L + y1 * SIN_L;
    const lv11 = -x1 * SIN_L + y1 * COS_L;

    const minLu = Math.min(lu00, lu10, lu01, lu11);
    const maxLu = Math.max(lu00, lu10, lu01, lu11);
    const minLv = Math.min(lv00, lv10, lv01, lv11);
    const maxLv = Math.max(lv00, lv10, lv01, lv11);

    const startRow = Math.floor(minLv / rowHeight);
    const endRow = Math.ceil(maxLv / rowHeight);
    const numRows = endRow - startRow + 1;
    const numCols = Math.ceil((maxLu - minLu) / spacing) + 2;
    const totalInstances = numRows * numCols;
    if (totalInstances <= 0) return;

    if (glCanvas.width < targetW) glCanvas.width = targetW;
    if (glCanvas.height < targetH) glCanvas.height = targetH;

    if (gridCols > renderer.heightTexW || gridRows > renderer.heightTexH) {
        const newW = Math.max(gridCols, renderer.heightTexW);
        const newH = Math.max(gridRows, renderer.heightTexH);
        gl.bindTexture(gl.TEXTURE_2D, renderer.heightTex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, newW, newH, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        renderer.heightTexW = newW;
        renderer.heightTexH = newH;

        gl.bindTexture(gl.TEXTURE_2D, renderer.fieldTex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, newW, newH, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        renderer.fieldTexW = newW;
        renderer.fieldTexH = newH;
    }

    gl.bindVertexArray(renderer.vao);

    // Pass 1a: Coarse Heightfield FBO
    gl.bindFramebuffer(gl.FRAMEBUFFER, renderer.heightFbo);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.BLEND);
    gl.viewport(0, 0, gridCols, gridRows);

    gl.useProgram(renderer.hfProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, renderer.permTex);
    gl.uniform1i(renderer.hfLocs.perm, 0);
    gl.uniform4f(renderer.hfLocs.grid, gridOriginU, gridOriginV, cellSize, t);
    gl.uniform4f(renderer.hfLocs.wave, waveFreqU, waveFreqV, warpFreq, warpStrength);
    gl.uniform4f(renderer.hfLocs.timeRates, WARP_TIME, WAVE_DRIFT_U, WAVE_DRIFT_V, WAVE_TIME);

    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // Pass 1b: Precomputed (dx, dy, crest) Field FBO (hardware-bilinear for Pass 2)
    gl.bindFramebuffer(gl.FRAMEBUFFER, renderer.fieldFbo);
    gl.useProgram(renderer.fieldProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, renderer.heightTex);
    gl.uniform1i(renderer.fieldLocs.heightTex, 0);
    gl.uniform4f(
        renderer.fieldLocs.fieldParams,
        0.5 * invCellSize,
        slopeStrength,
        maxDisp,
        crestPower
    );
    gl.uniform2i(renderer.fieldLocs.gridDims, gridCols - 1, gridRows - 1);

    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // Pass 2: Single-vertex gl.POINTS 4-Pointed Stars into top-left of glCanvas
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const vpY = glCanvas.height - targetH;
    gl.viewport(0, vpY, targetW, targetH);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(0, vpY, targetW, targetH);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    gl.useProgram(renderer.starProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, renderer.fieldTex);
    gl.uniform1i(renderer.starLocs.fieldTex, 0);

    gl.uniform4f(renderer.starLocs.view, w, h, dpr, worldOffsetX);
    gl.uniform4f(renderer.starLocs.grid, gridOriginU, gridOriginV, invCellSize, margin);
    gl.uniform4f(
        renderer.starLocs.fieldSize,
        1 / renderer.fieldTexW,
        1 / renderer.fieldTexH,
        gridCols - 2,
        gridRows - 2
    );
    gl.uniform4f(renderer.starLocs.lattice, minLu, spacing, rowHeight, maxDisp);
    gl.uniform2f(renderer.starLocs.rot, COS_L, SIN_L);
    gl.uniform2i(renderer.starLocs.gridStart, startRow, numCols);
    gl.uniform4f(
        renderer.starLocs.style0,
        alphaMin,
        alphaMax - alphaMin,
        baseRadiusCenter,
        baseRadiusJitter
    );
    gl.uniform4f(
        renderer.starLocs.style1,
        radiusMinScale,
        radiusRangeScale,
        STAR_RADIUS_SCALE,
        inst.inkRgba[3]
    );
    gl.uniform1f(renderer.starLocs.maxPointSize, renderer.maxPointSize);
    gl.uniform3f(renderer.starLocs.inkRgb, inst.inkRgba[0], inst.inkRgba[1], inst.inkRgba[2]);

    gl.drawArrays(gl.POINTS, 0, totalInstances);

    // Blit synchronously to the instance's 2D canvas without clearRect
    const { ctx } = inst;
    ctx.save();
    ctx.resetTransform();
    ctx.globalCompositeOperation = "copy";
    ctx.drawImage(glCanvas, 0, 0, targetW, targetH, 0, 0, targetW, targetH);
    ctx.restore();
}

function handleWebGLRestored() {
    for (const inst of activeInstances) {
        inst.needsImmediateRender = true;
    }
    ensureLoopRunning();
}

function renderInstance(inst: ActiveInstance, t: number) {
    const { canvas, width: w, height: h } = inst;
    if (w <= 0 || h <= 0) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.round(w * dpr);
    const targetH = Math.round(h * dpr);

    if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
    }

    if (inst.colorDirty) {
        inst.inkRgba = parseCssColorToRgba(getComputedStyle(canvas).color || "#9ea8b0");
        inst.colorDirty = false;
    }

    const renderer = getSharedWebGLRenderer(handleWebGLRestored);
    if (renderer) {
        renderInstanceWebGL(renderer, inst, t, dpr, targetW, targetH);
    }

    inst.needsImmediateRender = false;
}

function renderFrame(now: number) {
    rafId = null;
    if (document.hidden || !hasVisibleActiveInstance()) {
        return;
    }

    if (!startTime) startTime = now;
    const t = now - startTime;
    const elapsedSinceLastRender = lastRenderTime === 0 ? FRAME_INTERVAL_MS : now - lastRenderTime;
    const shouldAnimateFrame = elapsedSinceLastRender >= FRAME_INTERVAL_MS;

    if (shouldAnimateFrame) {
        lastRenderTime = now;
    }

    for (const inst of activeInstances) {
        if (!inst.isVisible) continue;
        if (shouldAnimateFrame || inst.needsImmediateRender) {
            renderInstance(inst, t);
        }
    }

    if (
        activeInstances.size > 0 &&
        !prefersReducedMotion &&
        hasVisibleActiveInstance() &&
        !document.hidden
    ) {
        rafId = requestAnimationFrame(renderFrame);
    }
}

/**
 * Mounts the hexagonal liquid heightmap canvas inside the given host element.
 * Inherits ink color from the host element's computed CSS `color`.
 * Returns an unmount cleanup function.
 */
export function mountNeuralMesh(
    hostEl: HTMLElement | undefined | null,
    options?: NeuralMeshOptions
): () => void {
    if (!hostEl || typeof window === "undefined") {
        return () => {};
    }

    let canvas = hostEl.querySelector<HTMLCanvasElement>(":scope > .neural-mesh-canvas");
    if (!canvas) {
        canvas = document.createElement("canvas");
        canvas.className = "neural-mesh-canvas";
        canvas.setAttribute("aria-hidden", "true");
        canvas.style.position = "absolute";
        canvas.style.inset = "0";
        canvas.style.width = "100%";
        canvas.style.height = "100%";
        canvas.style.pointerEvents = "none";
        canvas.style.borderRadius = "inherit";
        canvas.style.zIndex = "0";
        hostEl.prepend(canvas);
    }

    const ctx = canvas.getContext("2d", { alpha: true });
    if (!ctx) return () => {};

    ensureSharedObservers();

    const initialRect = hostEl.getBoundingClientRect();

    const instance: ActiveInstance = {
        canvas,
        ctx,
        hostEl,
        scaleHeight: options?.scaleHeight,
        width: initialRect.width,
        height: initialRect.height,
        offsetLeft: hostEl.offsetLeft || 0,
        inkRgba: [0.62, 0.66, 0.69, 1],
        colorDirty: true,
        isVisible: true,
        needsImmediateRender: true,
        resizeObserver: new ResizeObserver((entries) => {
            const entry = entries[0];
            if (!entry) return;
            const { width, height } = entry.contentRect;
            instance.width = width;
            instance.height = height;
            instance.offsetLeft = hostEl.offsetLeft || 0;
            instance.needsImmediateRender = true;
            if (prefersReducedMotion && instance.isVisible) {
                renderInstance(instance, 0);
            } else {
                ensureLoopRunning();
            }
        }),
    };

    activeInstances.add(instance);
    hostToInstance.set(hostEl, instance);
    instance.resizeObserver.observe(hostEl);
    intersectionObserver?.observe(hostEl);

    ensureLoopRunning();

    return () => {
        instance.resizeObserver.disconnect();
        intersectionObserver?.unobserve(hostEl);
        hostToInstance.delete(hostEl);
        activeInstances.delete(instance);
        if (canvas && canvas.parentNode === hostEl) {
            hostEl.removeChild(canvas);
        }
        cleanupSharedObserversIfIdle();
    };
}
