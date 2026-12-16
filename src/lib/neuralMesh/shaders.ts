export const FULLSCREEN_VERT = `#version 300 es
precision highp float;
void main() {
    vec2 pos = vec2(
        float((gl_VertexID & 1) << 2) - 1.0,
        float((gl_VertexID & 2) << 1) - 1.0
    );
    gl_Position = vec4(pos, 0.0, 1.0);
}`;

export const HEIGHTFIELD_FRAG = `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;

uniform usampler2D u_perm;
uniform vec4 u_grid;      // (gridOriginU, gridOriginV, cellSize, t)
uniform vec4 u_wave;      // (waveFreqU, waveFreqV, warpFreq, warpStrength)
uniform vec4 u_timeRates; // (WARP_TIME, WAVE_DRIFT_U, WAVE_DRIFT_V, WAVE_TIME)

out vec4 outColor;

const float F3 = 1.0 / 3.0;
const float G3 = 1.0 / 6.0;

const vec3 GRAD3[12] = vec3[12](
    vec3(1.0, 1.0, 0.0), vec3(-1.0, 1.0, 0.0), vec3(1.0, -1.0, 0.0), vec3(-1.0, -1.0, 0.0),
    vec3(1.0, 0.0, 1.0), vec3(-1.0, 0.0, 1.0), vec3(1.0, 0.0, -1.0), vec3(-1.0, 0.0, -1.0),
    vec3(0.0, 1.0, 1.0), vec3(0.0, -1.0, 1.0), vec3(0.0, 1.0, -1.0), vec3(0.0, -1.0, -1.0)
);

int perm(int idx) {
    return int(texelFetch(u_perm, ivec2(idx & 255, 0), 0).r);
}

float simplex3D(float xin, float yin, float zin) {
    float s = (xin + yin + zin) * F3;
    int i = int(floor(xin + s));
    int j = int(floor(yin + s));
    int k = int(floor(zin + s));
    float t = float(i + j + k) * G3;

    float x0 = xin - (float(i) - t);
    float y0 = yin - (float(j) - t);
    float z0 = zin - (float(k) - t);

    int i1, j1, k1;
    int i2, j2, k2;

    if (x0 >= y0) {
        if (y0 >= z0) {
            i1 = 1; j1 = 0; k1 = 0; i2 = 1; j2 = 1; k2 = 0;
        } else if (x0 >= z0) {
            i1 = 1; j1 = 0; k1 = 0; i2 = 1; j2 = 0; k2 = 1;
        } else {
            i1 = 0; j1 = 0; k1 = 1; i2 = 1; j2 = 0; k2 = 1;
        }
    } else if (y0 < z0) {
        i1 = 0; j1 = 0; k1 = 1; i2 = 0; j2 = 1; k2 = 1;
    } else if (x0 < z0) {
        i1 = 0; j1 = 1; k1 = 0; i2 = 0; j2 = 1; k2 = 1;
    } else {
        i1 = 0; j1 = 1; k1 = 0; i2 = 1; j2 = 1; k2 = 0;
    }

    float x1 = x0 - float(i1) + G3;
    float y1 = y0 - float(j1) + G3;
    float z1 = z0 - float(k1) + G3;
    float x2 = x0 - float(i2) + 2.0 * G3;
    float y2 = y0 - float(j2) + 2.0 * G3;
    float z2 = z0 - float(k2) + 2.0 * G3;
    float x3 = x0 - 1.0 + 3.0 * G3;
    float y3 = y0 - 1.0 + 3.0 * G3;
    float z3 = z0 - 1.0 + 3.0 * G3;

    int ii = i & 255;
    int jj = j & 255;
    int kk = k & 255;

    float n0 = 0.0;
    float n1 = 0.0;
    float n2 = 0.0;
    float n3 = 0.0;

    float t0 = 0.6 - x0 * x0 - y0 * y0 - z0 * z0;
    if (t0 > 0.0) {
        int gi = perm(ii + perm(jj + perm(kk))) % 12;
        vec3 g0 = GRAD3[gi];
        t0 *= t0;
        n0 = t0 * t0 * (g0.x * x0 + g0.y * y0 + g0.z * z0);
    }

    float t1 = 0.6 - x1 * x1 - y1 * y1 - z1 * z1;
    if (t1 > 0.0) {
        int gi = perm(ii + i1 + perm(jj + j1 + perm(kk + k1))) % 12;
        vec3 g1 = GRAD3[gi];
        t1 *= t1;
        n1 = t1 * t1 * (g1.x * x1 + g1.y * y1 + g1.z * z1);
    }

    float t2 = 0.6 - x2 * x2 - y2 * y2 - z2 * z2;
    if (t2 > 0.0) {
        int gi = perm(ii + i2 + perm(jj + j2 + perm(kk + k2))) % 12;
        vec3 g2 = GRAD3[gi];
        t2 *= t2;
        n2 = t2 * t2 * (g2.x * x2 + g2.y * y2 + g2.z * z2);
    }

    float t3 = 0.6 - x3 * x3 - y3 * y3 - z3 * z3;
    if (t3 > 0.0) {
        int gi = perm(ii + 1 + perm(jj + 1 + perm(kk + 1))) % 12;
        vec3 g3 = GRAD3[gi];
        t3 *= t3;
        n3 = t3 * t3 * (g3.x * x3 + g3.y * y3 + g3.z * z3);
    }

    return 32.0 * (n0 + n1 + n2 + n3);
}

void main() {
    float gu = u_grid.x + floor(gl_FragCoord.x) * u_grid.z;
    float gv = u_grid.y + floor(gl_FragCoord.y) * u_grid.z;
    float t = u_grid.w;

    float wt = t * u_timeRates.x;
    float wx = simplex3D(gu * u_wave.z + 13.7, gv * u_wave.z + 29.1, wt) * u_wave.w;
    float wy = simplex3D(gu * u_wave.z + 71.3, gv * u_wave.z + 53.9, wt) * u_wave.w;
    float wu = gu + wx;
    float wv = gv + wy;

    float ru = wu * 0.94 + wv * 0.34;
    float rv = -wu * 0.34 + wv * 0.94;
    float z = simplex3D(
        ru * u_wave.x - t * u_timeRates.y,
        rv * u_wave.y - t * u_timeRates.z,
        t * u_timeRates.w
    );

    float norm = clamp((z + 1.5) / 3.0, 0.0, 1.0);
    float q = floor(norm * 65535.0 + 0.5);
    float hi = floor(q / 256.0);
    float lo = q - hi * 256.0;
    outColor = vec4(hi / 255.0, lo / 255.0, 0.0, 1.0);
}`;

export const FIELD_FRAG = `#version 300 es
precision highp float;
precision highp int;

uniform sampler2D u_heightTex;
uniform vec4 u_fieldParams; // (invTwoCell, slopeStrength, maxDisp, crestPower)
uniform ivec2 u_gridDims;   // (gridCols - 1, gridRows - 1)

out vec4 outColor;

float decodeHeight(ivec2 coord) {
    ivec2 c = clamp(coord, ivec2(0), u_gridDims);
    vec2 rg = texelFetch(u_heightTex, c, 0).rg;
    float q = rg.r * 65280.0 + rg.g * 255.0;
    return (q / 65535.0) * 3.0 - 1.5;
}

void main() {
    ivec2 p = ivec2(gl_FragCoord.xy);
    float z = decodeHeight(p);
    float dzDu = (decodeHeight(p + ivec2(1, 0)) - decodeHeight(p - ivec2(1, 0))) * u_fieldParams.x;
    float dzDv = (decodeHeight(p + ivec2(0, 1)) - decodeHeight(p - ivec2(0, 1))) * u_fieldParams.x;

    float rawDx = u_fieldParams.y * dzDu;
    float rawDy = u_fieldParams.y * dzDv;
    float rawMag = sqrt(rawDx * rawDx + rawDy * rawDy);
    float maxDisp = u_fieldParams.z;
    float dx = 0.0;
    float dy = 0.0;
    if (rawMag > 1e-6) {
        float scale = (maxDisp * tanh(rawMag / maxDisp)) / rawMag;
        dx = rawDx * scale;
        dy = rawDy * scale;
    }

    float h01 = clamp(z * 0.5 + 0.5, 0.0, 1.0);
    float smoothH = h01 * h01 * (3.0 - 2.0 * h01);
    float crest = pow(smoothH, u_fieldParams.w);

    outColor = vec4((dx / maxDisp) * 0.5 + 0.5, (dy / maxDisp) * 0.5 + 0.5, crest, 1.0);
}`;

export const STAR_POINT_VERT = `#version 300 es
precision highp float;
precision highp int;

uniform sampler2D u_fieldTex;
uniform vec4 u_view;      // (w, h, dpr, worldOffsetX)
uniform vec4 u_grid;      // (gridOriginU, gridOriginV, invCellSize, margin)
uniform vec4 u_fieldSize; // (invFieldTexW, invFieldTexH, maxGridX, maxGridY)
uniform vec4 u_lattice;   // (minLu, spacing, rowHeight, maxDisp)
uniform vec2 u_rot;       // (cosL, sinL)
uniform ivec2 u_gridStart; // (startRow, numCols)
uniform vec4 u_style0;    // (alphaMin, alphaRange, baseRadiusCenter, baseRadiusJitter)
uniform vec4 u_style1;    // (radiusMinScale, radiusRangeScale, starRadiusScale, inkAlpha)
uniform float u_maxPointSize;

out float v_padScale;
out float v_invSrPx;
out float v_alpha;

void main() {
    int numCols = u_gridStart.y;
    int rowIdx = gl_VertexID / numCols;
    int colIdx = gl_VertexID - rowIdx * numCols;
    int row = u_gridStart.x + rowIdx;

    float spacing = u_lattice.y;
    float rowOffset = (row & 1) != 0 ? spacing * 0.5 : 0.0;
    int startCol = int(floor((u_lattice.x - rowOffset) / spacing));
    int col = startCol + colIdx;

    float lv = float(row) * u_lattice.z;
    float lu = float(col) * spacing + rowOffset;

    float worldU = lu * u_rot.x - lv * u_rot.y;
    float worldV = lu * u_rot.y + lv * u_rot.x;
    float u = worldU - u_view.w;
    float v = worldV;

    float w = u_view.x;
    float h = u_view.y;
    float margin = u_grid.w;

    if (u < -margin || u > w + margin || v < -margin || v > h + margin) {
        gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
        gl_PointSize = 0.0;
        return;
    }

    float fx = clamp((worldU - u_grid.x) * u_grid.z, 1.0, u_fieldSize.z);
    float fy = clamp((worldV - u_grid.y) * u_grid.z, 1.0, u_fieldSize.w);
    vec3 field = texture(
        u_fieldTex,
        vec2((fx + 0.5) * u_fieldSize.x, (fy + 0.5) * u_fieldSize.y)
    ).rgb;

    float maxDisp = u_lattice.w;
    float x = u + (field.r * 2.0 - 1.0) * maxDisp;
    float y = v + (field.g * 2.0 - 1.0) * maxDisp;

    if (x < -3.0 || x > w + 3.0 || y < -3.0 || y > h + 3.0) {
        gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
        gl_PointSize = 0.0;
        return;
    }

    float crest = field.b;
    float baseRadius = u_style0.z + u_style0.w * sin(12.9898 * float(col + 100) + 78.233 * float(row + 100));
    float radius = baseRadius * (u_style1.x + u_style1.y * crest);

    float srPx = radius * u_style1.z * u_view.z;
    float pointSize = min(srPx * 2.0 + 3.0, u_maxPointSize);
    gl_PointSize = pointSize;
    v_padScale = pointSize / max(srPx * 2.0, 1e-4);
    v_invSrPx = 1.0 / max(srPx, 1e-4);
    v_alpha = (u_style0.x + u_style0.y * crest) * u_style1.w;
    gl_Position = vec4((x / w) * 2.0 - 1.0, 1.0 - (y / h) * 2.0, 0.0, 1.0);
}`;

export const STAR_POINT_FRAG = `#version 300 es
precision highp float;

uniform vec3 u_inkRgb;

in float v_padScale;
in float v_invSrPx;
in float v_alpha;

out vec4 outColor;

void main() {
    vec2 p = (gl_PointCoord * 2.0 - 1.0) * v_padScale;
    vec4 offs = vec4(-0.375, -0.125, 0.125, 0.375) * v_invSrPx;
    vec4 ax = abs(p.x + offs);
    vec4 ay = abs(p.y + offs);
    vec4 sx = mix(sqrt(ax), ax, 0.25);
    vec4 sy = mix(sqrt(ay), ay, 0.25);
    float soft = 0.55 * v_invSrPx;
    float edgeHi = 1.0 + soft;
    float invWidth = 0.5 / soft;
    float hits =
        dot(clamp((edgeHi - (sx + sy.x)) * invWidth, 0.0, 1.0), vec4(1.0)) +
        dot(clamp((edgeHi - (sx + sy.y)) * invWidth, 0.0, 1.0), vec4(1.0)) +
        dot(clamp((edgeHi - (sx + sy.z)) * invWidth, 0.0, 1.0), vec4(1.0)) +
        dot(clamp((edgeHi - (sx + sy.w)) * invWidth, 0.0, 1.0), vec4(1.0));
    if (hits <= 0.0) discard;
    float a = (hits * 0.0625) * v_alpha;
    outColor = vec4(u_inkRgb * a, a);
}`;
