import { isFlat, makeSeeds, placeShape, tiltOf, type Seeds, type ShapeId } from './shapes';

export type Tool = 'rotate' | 'grab' | 'push' | 'pull' | 'swirl' | 'move';
export type PointStyle = 'round' | 'square' | 'ring' | 'spark';
export type RGB = [number, number, number];

export interface EngineLook {
  shape: ShapeId;
  colors: [RGB, RGB, RGB];
  point: PointStyle;
  count: number;
  size: number;
  speed: number;
  turbulence: number;
  /** How hard the pointer acts. */
  force: number;
  glow: boolean;
  zoom: number;
  offsetX: number;
  offsetY: number;
  tool: Tool;
}

export const MAX_PARTICLES = 60_000;
const MIN_PARTICLES = 1_500;
const CAMERA = 3.4;
const FOCAL = 2.5;
const POINTS: PointStyle[] = ['round', 'square', 'ring', 'spark'];

const VERTEX = `#version 300 es
in vec4 aPos;
in float aRand;
uniform vec2 uScale;
uniform vec2 uOffset;
uniform float uSize;
uniform vec3 uA, uB, uC;
uniform vec4 uTint;
out vec4 vColor;
void main() {
  float d = max(0.35, ${CAMERA.toFixed(1)} - aPos.z);
  gl_Position = vec4(aPos.xy * uScale / d + uOffset, 0.0, 1.0);
  gl_PointSize = max(1.0, uSize * (0.55 + aRand * 0.9) * ${CAMERA.toFixed(1)} / d);
  vec3 col = aPos.w < 0.5 ? mix(uA, uB, aPos.w * 2.0) : mix(uB, uC, aPos.w * 2.0 - 1.0);
  col = mix(col, uTint.rgb, uTint.a);
  float near = clamp((aPos.z + 1.3) / 2.6, 0.0, 1.0);
  vColor = vec4(col, (0.28 + 0.72 * near) * (0.55 + 0.45 * aRand));
}`;

const FRAGMENT = `#version 300 es
precision mediump float;
in vec4 vColor;
uniform int uStyle;
uniform float uGlow;
out vec4 frag;
void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float r = length(p);
  float a = 1.0;
  if (uStyle == 0) a = 1.0 - smoothstep(0.55, 1.0, r);
  else if (uStyle == 2) a = smoothstep(0.45, 0.62, r) * (1.0 - smoothstep(0.82, 1.0, r));
  else if (uStyle == 3) a = clamp((0.12 / (abs(p.x) + 0.06) * 0.5 + 0.12 / (abs(p.y) + 0.06) * 0.5) * (1.0 - r), 0.0, 1.0);
  a *= vColor.a * mix(1.0, 0.8, uGlow);
  if (a < 0.01) discard;
  frag = vec4(vColor.rgb * a, a);
}`;

/**
 * Particles held to a shape by springs and simulated on the CPU, so they can be grabbed, thrown,
 * pushed and blown apart, then find their place again. WebGL2 only draws them.
 */
export class ParticleEngine {
  private gl: WebGL2RenderingContext;
  private program!: WebGLProgram;
  private buffer!: WebGLBuffer;
  private uniforms: Record<string, WebGLUniformLocation | null> = {};
  private seeds: Seeds = makeSeeds(MAX_PARTICLES);
  private target = new Float32Array(MAX_PARTICLES * 4);
  private pos = new Float32Array(MAX_PARTICLES * 4);
  private vel = new Float32Array(MAX_PARTICLES * 3);
  private jumped = new Uint8Array(MAX_PARTICLES);
  private placed: ShapeId;
  private series: number[] = [];
  private raf = 0;
  private last = 0;
  private time = 0;
  private yaw = 0.4;
  private pitch = 0.32;
  /** Eased towards after a change of shape, until the user turns it. */
  private tilt?: number;
  private spin = 0;
  private tint = { color: [1, 1, 1] as RGB, level: 0 };
  private pointer = { x: 0, y: 0, vx: 0, vy: 0, down: false, inside: false };
  /** Share of the requested particles really simulated: drops when the device cannot keep up. */
  private quality = 1;
  private slowFrames = 0;
  private fastFrames = 0;
  private calm = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  private lost = false;
  paused = false;
  onFrame: () => void = () => {};

  constructor(private canvas: HTMLCanvasElement, public look: EngineLook) {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, powerPreference: 'high-performance' });
    if (!gl) throw new Error('WebGL2 indisponible');
    this.gl = gl;
    this.setup();
    this.placed = look.shape;
    this.pitch = tiltOf(look.shape);
    // Start scattered: the shape assembles itself on arrival.
    placeShape(look.shape, MAX_PARTICLES, this.seeds, 0, this.series, this.target);
    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.pos[i * 4] = this.seeds.g[i] * 1.1;
      this.pos[i * 4 + 1] = this.seeds.h[i] * 0.8;
      this.pos[i * 4 + 2] = (this.seeds.w[i] - 0.5) * 2;
    }
    canvas.addEventListener('webglcontextlost', this.onLost);
    canvas.addEventListener('webglcontextrestored', this.onRestored);
  }

  private onLost = (e: Event) => {
    e.preventDefault();
    this.lost = true;
  };

  private onRestored = () => {
    this.setup();
    this.lost = false;
  };

  private setup() {
    const gl = this.gl;
    const compile = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
      return s;
    };
    const p = (this.program = gl.createProgram()!);
    gl.attachShader(p, compile(gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, FRAGMENT));
    gl.linkProgram(p);
    gl.useProgram(p);
    for (const u of ['uScale', 'uOffset', 'uSize', 'uA', 'uB', 'uC', 'uTint', 'uStyle', 'uGlow']) this.uniforms[u] = gl.getUniformLocation(p, u);

    const rand = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, rand);
    gl.bufferData(gl.ARRAY_BUFFER, this.seeds.w, gl.STATIC_DRAW);
    const aRand = gl.getAttribLocation(p, 'aRand');
    gl.enableVertexAttribArray(aRand);
    gl.vertexAttribPointer(aRand, 1, gl.FLOAT, false, 0, 0);

    this.buffer = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, this.pos.byteLength, gl.DYNAMIC_DRAW);
    const aPos = gl.getAttribLocation(p, 'aPos');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 4, gl.FLOAT, false, 0, 0);
    gl.enable(gl.BLEND);
    gl.clearColor(0.02, 0.02, 0.028, 1);
  }

  start() {
    if (this.raf) return;
    this.last = performance.now();
    const loop = (now: number) => {
      this.raf = requestAnimationFrame(loop);
      const dt = Math.min(0.05, (now - this.last) / 1000);
      this.adapt(now - this.last);
      this.last = now;
      if (this.lost) return;
      if (!this.paused) this.step(dt);
      this.draw();
      this.onFrame();
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop() {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  destroy() {
    this.stop();
    this.canvas.removeEventListener('webglcontextlost', this.onLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onRestored);
    this.gl.deleteBuffer(this.buffer);
    this.gl.deleteProgram(this.program);
  }

  get active() {
    return Math.round(Math.max(MIN_PARTICLES, Math.min(MAX_PARTICLES, this.look.count) * this.quality));
  }

  private adapt(ms: number) {
    if (ms > 200) return; // the window was hidden
    // 40: a phone in low power mode is held at 30 images per second whatever we draw.
    this.slowFrames = ms > 40 ? this.slowFrames + 1 : Math.max(0, this.slowFrames - 0.5);
    this.fastFrames = ms < 36 ? this.fastFrames + 1 : 0;
    if (this.slowFrames > 20 && this.quality > 0.1) {
      this.quality *= 0.75;
      this.slowFrames = 0;
    } else if (this.fastFrames > 900 && this.quality < 1) {
      this.quality = Math.min(1, this.quality * 1.15);
      this.fastFrames = 0;
    }
  }

  setSeries(s: number[]) {
    this.series = s;
  }

  // Effects

  /** Blows the shape apart, strength about 0.5 to 3. */
  burst(strength: number, color: RGB) {
    const k = this.calm ? 0.3 : 1;
    for (let i = 0; i < this.active; i++) {
      const x = this.pos[i * 4], y = this.pos[i * 4 + 1], z = this.pos[i * 4 + 2];
      const d = Math.sqrt(x * x + y * y + z * z) + 0.15;
      const f = (strength * k * (0.5 + this.seeds.b[i] * 1.6)) / d;
      this.vel[i * 3] += x * f;
      this.vel[i * 3 + 1] += y * f + strength * k * 0.3;
      this.vel[i * 3 + 2] += z * f;
    }
    this.tint = { color, level: 0.75 };
  }

  /** A loss: the shape sinks and dims to `color`. */
  sink(strength: number, color: RGB) {
    const k = this.calm ? 0.3 : 1;
    for (let i = 0; i < this.active; i++) this.vel[i * 3 + 1] -= strength * k * (0.4 + this.seeds.b[i]);
    this.tint = { color, level: 0.85 };
  }

  // Pointer, in CSS pixels relative to the canvas

  pointerMove(px: number, py: number) {
    const w = this.canvas.clientWidth || 1, h = this.canvas.clientHeight || 1;
    const p = this.pointer;
    const s = this.scale();
    // Position on the plane z = 0, in the units of the shape.
    const x = (((px / w) * 2 - 1 - this.look.offsetX) * CAMERA) / s[0];
    const y = ((1 - (py / h) * 2 - this.look.offsetY) * CAMERA) / s[1];
    const dx = x - p.x, dy = y - p.y;
    if (p.inside && p.down) {
      if (this.look.tool === 'rotate') {
        this.tilt = undefined;
        this.yaw += dx * 1.4;
        this.pitch = Math.max(-1.4, Math.min(1.4, this.pitch - dy * 1.4));
        this.spin = dx * 1.4 * 20;
      } else if (this.look.tool === 'move') {
        this.look.offsetX = Math.max(-0.9, Math.min(0.9, this.look.offsetX + (dx * s[0]) / CAMERA));
        this.look.offsetY = Math.max(-0.9, Math.min(0.9, this.look.offsetY + (dy * s[1]) / CAMERA));
        p.inside = true;
        return; // the plane moved with the pointer: x and y are unchanged
      }
    }
    if (p.inside) {
      p.vx += dx * 30;
      p.vy += dy * 30;
    }
    p.x = x;
    p.y = y;
    p.inside = true;
  }

  pointerDown(px: number, py: number) {
    this.pointer.inside = false; // no jump from the last known position
    this.pointerMove(px, py);
    this.pointer.down = true;
  }

  pointerUp() {
    this.pointer.down = false;
  }

  pointerLeave() {
    this.pointer.down = false;
    this.pointer.inside = false;
  }

  private scale(): [number, number] {
    const aspect = (this.canvas.clientWidth || 1) / (this.canvas.clientHeight || 1);
    const fit = Math.min(1, aspect / 1.45) * this.look.zoom * FOCAL;
    return [fit / aspect, fit];
  }

  /** Screen position of a particle, CSS pixels. */
  project(i: number): [number, number] {
    const s = this.scale();
    const d = Math.max(0.35, CAMERA - this.pos[i * 4 + 2]);
    const x = (this.pos[i * 4] * s[0]) / d + this.look.offsetX;
    const y = (this.pos[i * 4 + 1] * s[1]) / d + this.look.offsetY;
    return [((x + 1) / 2) * this.canvas.clientWidth, ((1 - y) / 2) * this.canvas.clientHeight];
  }

  private step(dt: number) {
    const l = this.look;
    const n = this.active;
    const speed = this.calm ? l.speed * 0.2 : l.speed;
    this.time += dt * speed;
    this.spin *= Math.exp(-dt * 2.5);
    const flat = isFlat(l.shape);
    if (flat) {
      // Eases back to face the viewer, with a gentle sway.
      const sway = Math.sin(this.time * 0.5) * 0.22;
      if (!(this.pointer.down && l.tool === 'rotate')) {
        this.yaw += (sway - Math.atan2(Math.sin(this.yaw), Math.cos(this.yaw))) * Math.min(1, dt * 1.5);
        this.pitch += (0.08 - this.pitch) * Math.min(1, dt * 1.5);
      }
    } else {
      if (this.placed !== l.shape) this.tilt = tiltOf(l.shape);
      if (this.tilt !== undefined) this.pitch += (this.tilt - this.pitch) * Math.min(1, dt * 2);
      this.yaw += dt * (speed * 0.22 + this.spin);
    }
    placeShape(l.shape, n, this.seeds, this.time, this.series, this.target, this.jumped);
    // After a change of shape every particle travels: only restarts inside one shape teleport.
    const teleport = this.placed === l.shape && l.shape !== 'marche';
    this.placed = l.shape;

    const cy = Math.cos(this.yaw), sy = Math.sin(this.yaw), cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
    const { pos, vel, target, pointer: p } = this;
    const { a, b } = this.seeds;
    const stiff = 26;
    const damp = Math.exp(-dt * 6.2);
    const turb = l.turbulence * 2.2;
    const t = this.time;
    const press = p.inside && l.tool !== 'rotate' && l.tool !== 'move' ? (p.down ? 1 : 0.18) : 0;
    const force = press * l.force * 60;
    const reach = 0.42;
    for (let i = 0, o = 0, v = 0; i < n; i++, o += 4, v += 3) {
      const mx = target[o], my = target[o + 1], mz = target[o + 2];
      const rx = mx * cy + mz * sy, rz = mz * cy - mx * sy;
      const ty = my * cp - rz * sp, tz = my * sp + rz * cp;
      if (teleport && this.jumped[i]) {
        pos[o] = rx;
        pos[o + 1] = ty;
        pos[o + 2] = tz;
        vel[v] = vel[v + 1] = vel[v + 2] = 0;
      }
      const x = pos[o], y = pos[o + 1], z = pos[o + 2];
      let ax = (rx - x) * stiff, ay = (ty - y) * stiff, az = (tz - z) * stiff;
      if (turb > 0) {
        const ph = a[i] * 40;
        ax += Math.sin(y * 5 + t * 1.3 + ph) * turb;
        ay += Math.sin(z * 5 + t * 1.1 + ph * 1.3) * turb;
        az += Math.sin(x * 5 + t * 1.7 + ph * 0.7) * turb;
      }
      if (force > 0) {
        // Distance to the line of sight through the pointer, at the depth of the particle.
        const k = (CAMERA - z) / CAMERA;
        const dx = x - p.x * k, dy = y - p.y * k;
        const d2 = dx * dx + dy * dy;
        if (d2 < reach * reach * 4) {
          const f = force * Math.exp(-d2 / (reach * reach * 0.6));
          const d = Math.sqrt(d2) + 0.03;
          if (l.tool === 'pull') {
            ax -= (dx / d) * f * 0.8;
            ay -= (dy / d) * f * 0.8;
          } else if (l.tool === 'swirl') {
            ax += (-dy / d) * f - dx * f;
            ay += (dx / d) * f - dy * f;
          } else if (l.tool === 'grab' && p.down) {
            // Held particles stick to the pointer and keep its speed when released.
            const hold = (f / 60) * (0.6 + b[i] * 0.8);
            ax += -dx * 90 * hold + p.vx * 9 * hold;
            ay += -dy * 90 * hold + p.vy * 9 * hold;
          } else {
            ax += (dx / d) * f;
            ay += (dy / d) * f;
          }
        }
      }
      vel[v] = (vel[v] + ax * dt) * damp;
      vel[v + 1] = (vel[v + 1] + ay * dt) * damp;
      vel[v + 2] = (vel[v + 2] + az * dt) * damp;
      pos[o] = x + vel[v] * dt;
      pos[o + 1] = y + vel[v + 1] * dt;
      pos[o + 2] = z + vel[v + 2] * dt;
      pos[o + 3] += (target[o + 3] - pos[o + 3]) * Math.min(1, dt * 4);
    }
    const decay = Math.exp(-dt * 12);
    p.vx *= decay;
    p.vy *= decay;
    this.tint.level *= Math.exp(-dt * 1.1);
  }

  private draw() {
    const { gl, canvas, look: l, uniforms: u } = this;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(canvas.clientWidth * dpr)), h = Math.max(1, Math.round(canvas.clientHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    gl.viewport(0, 0, w, h);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (l.glow) gl.blendFunc(gl.ONE, gl.ONE);
    else gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    const s = this.scale();
    gl.uniform2f(u.uScale, s[0], s[1]);
    gl.uniform2f(u.uOffset, l.offsetX, l.offsetY);
    // Same look at every resolution. Shaped points need more pixels than plain dots.
    gl.uniform1f(u.uSize, l.size * (l.point === 'round' || l.point === 'square' ? 1 : 2.2) * dpr * Math.max(0.7, Math.min(1.6, canvas.clientHeight / 620)));
    gl.uniform3fv(u.uA, l.colors[0]);
    gl.uniform3fv(u.uB, l.colors[1]);
    gl.uniform3fv(u.uC, l.colors[2]);
    gl.uniform4f(u.uTint, ...this.tint.color, this.tint.level);
    gl.uniform1i(u.uStyle, Math.max(0, POINTS.indexOf(l.point)));
    gl.uniform1f(u.uGlow, l.glow ? 1 : 0);
    const n = this.active;
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.pos, 0, n * 4);
    gl.drawArrays(gl.POINTS, 0, n);
  }
}
