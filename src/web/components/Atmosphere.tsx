import { memo, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { usePrefersReducedMotion } from "../lib/fx";

interface AtmosphereProps {
  /** Optional still for the current scene. CSS light takes over when absent. */
  image?: string;
  /** 0 = calm candlelight, 1 = lockdown red. */
  heat: number;
  /** "floor" = warm dining room, "file" = cold evidence light. */
  world: "floor" | "file";
  /** How much of the still shows through (the chat keeps it low for legibility). */
  exposure?: number;
}

const VERT = `attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}`;

const FRAG = `
precision mediump float;
uniform vec2 u_res;
uniform float u_time;
uniform float u_heat;
uniform float u_cold;
uniform vec2 u_ptr;
float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1.,0.)),f.x),mix(hash(i+vec2(0.,1.)),hash(i+vec2(1.,1.)),f.x),f.y);}
float fbm(vec2 p){float v=0.,a=.5;for(int i=0;i<5;i++){v+=a*noise(p);p=p*2.03+vec2(11.3,7.1);a*=.5;}return v;}
void main(){
  vec2 p=(gl_FragCoord.xy-.5*u_res)/u_res.y;
  float t=u_time*.04;
  vec2 q=vec2(fbm(p*1.3+vec2(0.,t)),fbm(p*1.3+vec2(5.2,-t*1.2)));
  float s=fbm(p*1.7+1.7*q+vec2(t*.5,t*.25));
  float smoke=smoothstep(.38,.98,s);
  float pool=exp(-2.6*length(p-u_ptr));
  float bok=0.;
  for(int i=0;i<8;i++){
    float fi=float(i);
    vec2 c=vec2(sin(fi*12.9+t*(.7+fi*.06))*1.05,cos(fi*7.3+t*(.45+fi*.05))*.6);
    float r=.045+.07*hash(vec2(fi,3.));
    float d=length(p-c);
    bok+=smoothstep(r,r*.5,d)*(.07+.06*sin(u_time*(.5+fi*.19)+fi*2.));
  }
  vec3 warm=vec3(.95,.48,.2);
  vec3 wine=vec3(.55,.06,.1);
  vec3 cold=vec3(.2,.55,.6);
  vec3 alarm=vec3(1.,.12,.08);
  vec3 base=mix(mix(wine,warm,pool),cold,u_cold);
  float pulse=.65+.35*sin(u_time*(1.4+2.6*u_heat));
  vec3 col=base*(smoke*.42+pool*.3);
  col+=mix(warm,cold,u_cold)*bok*(1.-u_heat*.7);
  col+=alarm*u_heat*(smoke*.5+.08)*pulse;
  float vig=smoothstep(1.35,.2,length(p));
  gl_FragColor=vec4(col*vig,1.);
}`;

/** The longest side of the smoke canvas, in canvas pixels. */
const SMOKE_MAX_PX = 640;

/**
 * How much the smoke asks of the device. It starts at the first step and moves
 * down one whenever the screen is plainly not keeping up, so a slow phone gets
 * a calmer room instead of a stuttering one. It never moves back up: a device
 * that struggled once will struggle again.
 */
const QUALITY = [
  { fps: 30, scale: 1 },
  { fps: 20, scale: 0.75 },
  { fps: 12, scale: 0.5 },
] as const;
/** A frame slower than this, on average, means the device is behind (about 34 frames a second). */
const SLOW_FRAME_MS = 29;
/** How many frames are averaged before deciding. */
const WATCH_FRAMES = 90;
/** Frames in the first moments after the room appears are not judged: every device is busy then. */
const SETTLE_MS = 4000;

function compile(gl: WebGLRenderingContext, type: number, source: string): WebGLShader | null {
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

/**
 * The room itself: a still of the scene, drifting candle smoke and bokeh drawn
 * by a small fragment shader, film grain and a vignette. Suspicion heats it.
 */
export const Atmosphere = memo(function Atmosphere({ image, heat, world, exposure = 0.5 }: AtmosphereProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const reduced = usePrefersReducedMotion();
  // set once the device has shown it cannot keep up: the stylesheet then drops the moving grain too
  const [lite, setLite] = useState(false);
  const target = useRef({ heat, cold: world === "file" ? 1 : 0 });
  target.current = { heat, cold: world === "file" ? 1 : 0 };

  useEffect(() => {
    const canvas = canvasRef.current;
    const root = rootRef.current;
    if (!canvas || !root) return;
    const gl = canvas.getContext("webgl", { antialias: false, alpha: false, powerPreference: "low-power" });
    if (!gl) return;

    interface Uniforms {
      res: WebGLUniformLocation | null;
      time: WebGLUniformLocation | null;
      heat: WebGLUniformLocation | null;
      cold: WebGLUniformLocation | null;
      ptr: WebGLUniformLocation | null;
    }
    // Everything a fresh context needs. Runs again if the browser takes the context away and gives it back.
    const setup = (): Uniforms | null => {
      const vs = compile(gl, gl.VERTEX_SHADER, VERT);
      const fs = compile(gl, gl.FRAGMENT_SHADER, FRAG);
      const program = gl.createProgram();
      if (!vs || !fs || !program) return null;
      gl.attachShader(program, vs);
      gl.attachShader(program, fs);
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
      gl.useProgram(program);
      const buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      const attr = gl.getAttribLocation(program, "a");
      gl.enableVertexAttribArray(attr);
      gl.vertexAttribPointer(attr, 2, gl.FLOAT, false, 0, 0);
      gl.viewport(0, 0, canvas.width, canvas.height);
      return {
        res: gl.getUniformLocation(program, "u_res"),
        time: gl.getUniformLocation(program, "u_time"),
        heat: gl.getUniformLocation(program, "u_heat"),
        cold: gl.getUniformLocation(program, "u_cold"),
        ptr: gl.getUniformLocation(program, "u_ptr"),
      };
    };
    let uniforms = setup();
    if (!uniforms) return;

    const state = { heat: target.current.heat, cold: target.current.cold, px: 0, py: 0.25, tx: 0, ty: 0.25 };
    // where the pointer is, for the stylesheet: written once a frame, not once an event
    const lean = { x: 0, y: 0, dirty: false };
    let raf = 0;
    let last = 0;
    let running = true;
    let level = 0;
    // frame pacing, watched in windows of WATCH_FRAMES
    const pace = { prev: 0, judgeFrom: 0, total: 0, frames: 0, slowWindows: 0 };

    const resize = () => {
      // Smoke is soft, so it is drawn small and stretched: half size, and never
      // more than SMOKE_MAX_PX on the long side however large the screen is.
      const longSide = Math.max(root.clientWidth, root.clientHeight, 1);
      const scale = Math.min(0.5, SMOKE_MAX_PX / longSide) * QUALITY[level].scale;
      const w = Math.max(2, Math.floor(root.clientWidth * scale));
      const h = Math.max(2, Math.floor(root.clientHeight * scale));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
        gl.viewport(0, 0, w, h);
      }
    };
    const observer = new ResizeObserver(resize);
    observer.observe(root);
    resize();

    const draw = (now: number) => {
      if (!uniforms || gl.isContextLost()) return;
      state.heat += (target.current.heat - state.heat) * 0.04;
      state.cold += (target.current.cold - state.cold) * 0.06;
      state.px += (state.tx - state.px) * 0.05;
      state.py += (state.ty - state.py) * 0.05;
      gl.uniform2f(uniforms.res, canvas.width, canvas.height);
      gl.uniform1f(uniforms.time, now / 1000);
      gl.uniform1f(uniforms.heat, state.heat);
      gl.uniform1f(uniforms.cold, state.cold);
      gl.uniform2f(uniforms.ptr, state.px, state.py);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    // Two slow windows in a row, not one: a single stutter while a screen loads is not a slow device.
    const watchPace = (now: number) => {
      if (pace.prev === 0) pace.judgeFrom = now + SETTLE_MS; // the room has just appeared, or the tab has just come back
      const gap = now - pace.prev;
      pace.prev = now;
      if (now < pace.judgeFrom || gap > 250) return;
      pace.total += gap;
      if (++pace.frames < WATCH_FRAMES) return;
      const slow = pace.total / pace.frames > SLOW_FRAME_MS;
      pace.total = 0;
      pace.frames = 0;
      pace.slowWindows = slow ? pace.slowWindows + 1 : 0;
      if (pace.slowWindows < 2 || level >= QUALITY.length - 1) return;
      pace.slowWindows = 0;
      level += 1;
      setLite(true);
      resize();
    };
    const loop = (now: number) => {
      if (!running) return;
      raf = requestAnimationFrame(loop);
      watchPace(now);
      if (lean.dirty) {
        lean.dirty = false;
        root.style.setProperty("--px", lean.x.toFixed(3));
        root.style.setProperty("--py", lean.y.toFixed(3));
      }
      if (now - last < 1000 / QUALITY[level].fps - 1) return;
      last = now;
      draw(now);
    };

    const onPointer = (event: PointerEvent) => {
      const aspect = window.innerWidth / Math.max(1, window.innerHeight);
      state.tx = (event.clientX / window.innerWidth - 0.5) * aspect;
      state.ty = 0.5 - event.clientY / window.innerHeight;
      lean.x = (event.clientX / window.innerWidth - 0.5) * 2;
      lean.y = (event.clientY / window.innerHeight - 0.5) * 2;
      lean.dirty = true;
    };
    const start = () => {
      cancelAnimationFrame(raf);
      pace.prev = 0;
      running = !document.hidden && !reduced && uniforms !== null;
      if (running) raf = requestAnimationFrame(loop);
    };
    // A phone under memory pressure can take the context away. Without this the smoke would freeze for good.
    const onLost = (event: Event) => {
      event.preventDefault();
      running = false;
      cancelAnimationFrame(raf);
    };
    const onRestored = () => {
      uniforms = setup();
      if (reduced) draw(4000);
      else start();
    };
    canvas.addEventListener("webglcontextlost", onLost);
    canvas.addEventListener("webglcontextrestored", onRestored);

    if (reduced) {
      state.heat = target.current.heat;
      state.cold = target.current.cold;
      draw(4000);
      const settle = window.setInterval(() => {
        state.heat = target.current.heat;
        state.cold = target.current.cold;
        draw(4000);
      }, 600);
      return () => {
        window.clearInterval(settle);
        observer.disconnect();
        canvas.removeEventListener("webglcontextlost", onLost);
        canvas.removeEventListener("webglcontextrestored", onRestored);
      };
    }

    window.addEventListener("pointermove", onPointer, { passive: true });
    document.addEventListener("visibilitychange", start);
    start();
    return () => {
      running = false;
      cancelAnimationFrame(raf);
      observer.disconnect();
      window.removeEventListener("pointermove", onPointer);
      document.removeEventListener("visibilitychange", start);
      canvas.removeEventListener("webglcontextlost", onLost);
      canvas.removeEventListener("webglcontextrestored", onRestored);
    };
  }, [reduced]);

  return (
    <div
      ref={rootRef}
      className={`atmo atmo--${world}${heat > 0 ? " atmo--hot" : ""}${lite ? " atmo--lite" : ""}`}
      style={{ ["--heat" as string]: heat, ["--exposure" as string]: exposure }}
      aria-hidden="true"
    >
      <div className="atmo__stills">
        <AnimatePresence>
          {image && (
            <motion.div
              key={image}
              className="atmo__still"
              style={{ backgroundImage: `url(${image})` }}
              initial={{ opacity: 0, scale: 1.08 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 1.6, ease: [0.16, 1, 0.3, 1] }}
            />
          )}
        </AnimatePresence>
      </div>
      <div className="atmo__shade" />
      <canvas ref={canvasRef} className="atmo__smoke" />
      <div className="atmo__alarm" />
      <div className="atmo__vignette" />
      <div className="atmo__grain" />
    </div>
  );
});
