import {
    FIELD_FRAG,
    FULLSCREEN_VERT,
    HEIGHTFIELD_FRAG,
    STAR_POINT_FRAG,
    STAR_POINT_VERT,
} from "./shaders";
import { SIMPLEX_PERM } from "./noise";

export interface WebGLRendererState {
    canvas: HTMLCanvasElement;
    gl: WebGL2RenderingContext;
    contextLost: boolean;
    maxPointSize: number;
    vao: WebGLVertexArrayObject;
    permTex: WebGLTexture;
    heightFbo: WebGLFramebuffer;
    heightTex: WebGLTexture;
    heightTexW: number;
    heightTexH: number;
    fieldFbo: WebGLFramebuffer;
    fieldTex: WebGLTexture;
    fieldTexW: number;
    fieldTexH: number;
    hfProg: WebGLProgram;
    fieldProg: WebGLProgram;
    starProg: WebGLProgram;
    hfLocs: {
        perm: WebGLUniformLocation | null;
        grid: WebGLUniformLocation | null;
        wave: WebGLUniformLocation | null;
        timeRates: WebGLUniformLocation | null;
    };
    fieldLocs: {
        heightTex: WebGLUniformLocation | null;
        fieldParams: WebGLUniformLocation | null;
        gridDims: WebGLUniformLocation | null;
    };
    starLocs: {
        fieldTex: WebGLUniformLocation | null;
        view: WebGLUniformLocation | null;
        grid: WebGLUniformLocation | null;
        fieldSize: WebGLUniformLocation | null;
        lattice: WebGLUniformLocation | null;
        rot: WebGLUniformLocation | null;
        gridStart: WebGLUniformLocation | null;
        style0: WebGLUniformLocation | null;
        style1: WebGLUniformLocation | null;
        maxPointSize: WebGLUniformLocation | null;
        inkRgb: WebGLUniformLocation | null;
    };
}

let glState: WebGLRendererState | null = null;
let webglUnavailable = false;

function compileShader(
    gl: WebGL2RenderingContext,
    type: number,
    source: string
): WebGLShader | null {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        gl.deleteShader(shader);
        return null;
    }
    return shader;
}

function linkProgram(
    gl: WebGL2RenderingContext,
    vertSrc: string,
    fragSrc: string
): WebGLProgram | null {
    const vs = compileShader(gl, gl.VERTEX_SHADER, vertSrc);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);
    if (!vs || !fs) {
        if (vs) gl.deleteShader(vs);
        if (fs) gl.deleteShader(fs);
        return null;
    }
    const prog = gl.createProgram();
    if (!prog) {
        gl.deleteShader(vs);
        gl.deleteShader(fs);
        return null;
    }
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
        gl.deleteProgram(prog);
        return null;
    }
    return prog;
}

function initWebGLResources(
    canvas: HTMLCanvasElement,
    gl: WebGL2RenderingContext
): WebGLRendererState | null {
    const hfProg = linkProgram(gl, FULLSCREEN_VERT, HEIGHTFIELD_FRAG);
    const fieldProg = linkProgram(gl, FULLSCREEN_VERT, FIELD_FRAG);
    const starProg = linkProgram(gl, STAR_POINT_VERT, STAR_POINT_FRAG);
    const vao = gl.createVertexArray();
    const permTex = gl.createTexture();
    const heightFbo = gl.createFramebuffer();
    const heightTex = gl.createTexture();
    const fieldFbo = gl.createFramebuffer();
    const fieldTex = gl.createTexture();

    if (
        !hfProg ||
        !fieldProg ||
        !starProg ||
        !vao ||
        !permTex ||
        !heightFbo ||
        !heightTex ||
        !fieldFbo ||
        !fieldTex
    ) {
        if (hfProg) gl.deleteProgram(hfProg);
        if (fieldProg) gl.deleteProgram(fieldProg);
        if (starProg) gl.deleteProgram(starProg);
        if (vao) gl.deleteVertexArray(vao);
        if (permTex) gl.deleteTexture(permTex);
        if (heightFbo) gl.deleteFramebuffer(heightFbo);
        if (heightTex) gl.deleteTexture(heightTex);
        if (fieldFbo) gl.deleteFramebuffer(fieldFbo);
        if (fieldTex) gl.deleteTexture(fieldTex);
        return null;
    }

    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

    gl.bindTexture(gl.TEXTURE_2D, permTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.R8UI,
        256,
        1,
        0,
        gl.RED_INTEGER,
        gl.UNSIGNED_BYTE,
        SIMPLEX_PERM
    );

    gl.bindTexture(gl.TEXTURE_2D, heightTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);

    gl.bindFramebuffer(gl.FRAMEBUFFER, heightFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, heightTex, 0);

    gl.bindTexture(gl.TEXTURE_2D, fieldTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);

    gl.bindFramebuffer(gl.FRAMEBUFFER, fieldFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, fieldTex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    const pointRange = gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE) as Float32Array | null;
    const maxPointSize = pointRange?.[1] ?? 64;

    return {
        canvas,
        gl,
        contextLost: false,
        maxPointSize,
        vao,
        permTex,
        heightFbo,
        heightTex,
        heightTexW: 1,
        heightTexH: 1,
        fieldFbo,
        fieldTex,
        fieldTexW: 1,
        fieldTexH: 1,
        hfProg,
        fieldProg,
        starProg,
        hfLocs: {
            perm: gl.getUniformLocation(hfProg, "u_perm"),
            grid: gl.getUniformLocation(hfProg, "u_grid"),
            wave: gl.getUniformLocation(hfProg, "u_wave"),
            timeRates: gl.getUniformLocation(hfProg, "u_timeRates"),
        },
        fieldLocs: {
            heightTex: gl.getUniformLocation(fieldProg, "u_heightTex"),
            fieldParams: gl.getUniformLocation(fieldProg, "u_fieldParams"),
            gridDims: gl.getUniformLocation(fieldProg, "u_gridDims"),
        },
        starLocs: {
            fieldTex: gl.getUniformLocation(starProg, "u_fieldTex"),
            view: gl.getUniformLocation(starProg, "u_view"),
            grid: gl.getUniformLocation(starProg, "u_grid"),
            fieldSize: gl.getUniformLocation(starProg, "u_fieldSize"),
            lattice: gl.getUniformLocation(starProg, "u_lattice"),
            rot: gl.getUniformLocation(starProg, "u_rot"),
            gridStart: gl.getUniformLocation(starProg, "u_gridStart"),
            style0: gl.getUniformLocation(starProg, "u_style0"),
            style1: gl.getUniformLocation(starProg, "u_style1"),
            maxPointSize: gl.getUniformLocation(starProg, "u_maxPointSize"),
            inkRgb: gl.getUniformLocation(starProg, "u_inkRgb"),
        },
    };
}

export function getSharedWebGLRenderer(onRestored: () => void): WebGLRendererState | null {
    if (webglUnavailable) return null;
    if (glState) {
        return glState.contextLost ? null : glState;
    }

    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const gl = canvas.getContext("webgl2", {
        alpha: true,
        antialias: false,
        depth: false,
        stencil: false,
        premultipliedAlpha: true,
        preserveDrawingBuffer: false,
    });
    if (!gl) {
        webglUnavailable = true;
        return null;
    }

    const state = initWebGLResources(canvas, gl);
    if (!state) {
        webglUnavailable = true;
        return null;
    }

    canvas.addEventListener("webglcontextlost", (e) => {
        e.preventDefault();
        if (glState) {
            glState.contextLost = true;
        }
    });

    canvas.addEventListener("webglcontextrestored", () => {
        if (!glState) return;
        const restored = initWebGLResources(canvas, gl);
        if (restored) {
            glState = restored;
            onRestored();
        } else {
            webglUnavailable = true;
            glState = null;
        }
    });

    glState = state;
    return glState;
}

export function shrinkSharedWebGLRenderer() {
    if (!glState || glState.contextLost) return;
    const { gl, canvas, heightTex, fieldTex } = glState;
    canvas.width = 1;
    canvas.height = 1;
    gl.bindTexture(gl.TEXTURE_2D, heightTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    glState.heightTexW = 1;
    glState.heightTexH = 1;

    gl.bindTexture(gl.TEXTURE_2D, fieldTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    glState.fieldTexW = 1;
    glState.fieldTexH = 1;
}
