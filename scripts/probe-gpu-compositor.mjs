/**
 * Time-boxed WebGPU compositor feasibility probe (Sprint 3 B7).
 *
 * Launches headless Chromium with WebGPU enabled, reports the adapter, and
 * when one is available runs a tiny shader that uploads a 1920x1080 RGBA
 * source, applies a zoom/translate/alpha blend over a static background and
 * reads the result back to a buffer. This is a probe, not production code.
 *
 * Usage: node scripts/probe-gpu-compositor.mjs [--out path]
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import { chromium } from 'playwright';

const outIndex = process.argv.indexOf('--out');
const outPath = outIndex >= 0 ? process.argv[outIndex + 1] : null;

const html = `<!doctype html><meta charset="utf-8"><canvas id="c" width="1920" height="1080"></canvas>
<script>
window.__probeGpu = async () => {
  const result = { webgpu: Boolean(navigator.gpu), adapter: null, device: false, timings: null, error: null };
  if (!navigator.gpu) return result;
  try {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return result;
    result.adapter = {
      info: adapter.info ? {
        vendor: adapter.info.vendor, architecture: adapter.info.architecture,
        device: adapter.info.device, description: adapter.info.description,
      } : null,
      features: [...adapter.features].slice(0, 12),
    };
    const device = await adapter.requestDevice();
    result.device = true;
    const W = 1920, H = 1080;
    const shader = device.createShaderModule({ code: [
      'struct Params { zoom: vec2f, offset: vec2f, alpha: f32, pad: f32 };',
      '@group(0) @binding(0) var samp: sampler;',
      '@group(0) @binding(1) var srcTex: texture_2d<f32>;',
      '@group(0) @binding(2) var bgTex: texture_2d<f32>;',
      '@group(0) @binding(3) var<uniform> params: Params;',
      'struct VSOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f };',
      '@vertex fn vs(@builtin(vertex_index) i: u32) -> VSOut {',
      '  var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));',
      '  var o: VSOut;',
      '  o.pos = vec4f(p[i], 0.0, 1.0);',
      '  o.uv = vec2f((p[i].x + 1.0) * 0.5, (1.0 - p[i].y) * 0.5);',
      '  return o;',
      '}',
      '@fragment fn fs(input: VSOut) -> @location(0) vec4f {',
      '  let bg = textureSample(bgTex, samp, input.uv);',
      '  let suv = (input.uv - vec2f(0.5)) * params.zoom + vec2f(0.5) + params.offset;',
      '  if (suv.x < 0.0 || suv.x > 1.0 || suv.y < 0.0 || suv.y > 1.0) { return bg; }',
      '  let fg = textureSample(srcTex, samp, suv);',
      '  return vec4f(mix(bg.rgb, fg.rgb, params.alpha), 1.0);',
      '}',
    ].join(String.fromCharCode(10)) });
    const module = shader;
    const pipe = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module, entryPoint: 'vs' },
      fragment: { module, entryPoint: 'fs', targets: [{ format: 'rgba8unorm' }] },
      primitive: { topology: 'triangle-list' },
    });
    const makeTex = (fill) => {
      const tex = device.createTexture({ size: [W, H, 1], format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT });
      const data = new Uint8Array(W * H * 4);
      for (let i = 0; i < data.length; i += 4) { data[i] = fill[0]; data[i+1] = fill[1]; data[i+2] = fill[2]; data[i+3] = fill[3]; }
      device.queue.writeTexture({ texture: tex }, data, { bytesPerRow: W * 4 }, [W, H, 1]);
      return { tex, data };
    };
    const src = makeTex([40, 160, 240, 255]);
    const bg = makeTex([10, 20, 30, 255]);
    const out = device.createTexture({ size: [W, H, 1], format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC | GPUTextureUsage.TEXTURE_BINDING });
    const read = device.createBuffer({ size: W * H * 4, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const uniform = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    const bind = device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [
      { binding: 0, resource: sampler }, { binding: 1, resource: src.tex.createView() },
      { binding: 2, resource: bg.tex.createView() }, { binding: 3, resource: { buffer: uniform } },
    ]});
    const upload = new Float32Array([1.25, 1.25, 0.02, -0.01, 0.8, 0]);
    const frames = 15;
    const timings = { uploadMs: [], renderMs: [], readbackMs: [] };
    let totalStart = performance.now();
    for (let f = 0; f < frames; f++) {
      const t0 = performance.now();
      device.queue.writeTexture({ texture: src.tex }, src.data, { bytesPerRow: W * 4 }, [W, H, 1]);
      device.queue.writeBuffer(uniform, 0, upload);
      const t1 = performance.now();
      const enc = device.createCommandEncoder();
      const pass = enc.beginRenderPass({ colorAttachments: [{ view: out.createView(), loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } }] });
      pass.setPipeline(pipe); pass.setBindGroup(0, bind); pass.draw(3); pass.end();
      enc.copyTextureToBuffer({ texture: out }, { buffer: read, bytesPerRow: W * 4, rowsPerImage: H }, [W, H, 1]);
      device.queue.submit([enc.finish()]);
      const t2 = performance.now();
      await read.mapAsync(GPUMapMode.READ);
      read.unmap();
      const t3 = performance.now();
      timings.uploadMs.push(+(t2 - t1).toFixed(2));
      timings.renderMs.push(+(t2 - t1).toFixed(2));
      timings.readbackMs.push(+(t3 - t2).toFixed(2));
    }
    await device.queue.onSubmittedWorkDone();
    const totalMs = performance.now() - totalStart;
    const avg = (a) => +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(2);
    result.timings = {
      frames, totalMs: +totalMs.toFixed(1), avgUploadMs: avg(timings.uploadMs),
      avgSubmitMs: avg(timings.renderMs), avgReadbackMs: avg(timings.readbackMs),
      peakBufferMiB: +((W * H * 4 * 4) / (1024 * 1024)).toFixed(2),
    };
    device.destroy();
  } catch (error) { result.error = String(error && error.message ? error.message : error); }
  return result;
};
</script>`;

const attempts = [
  { name: 'default-headless', args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] },
  {
    name: 'd3d11-gpu',
    args: [
      '--enable-unsafe-webgpu',
      '--enable-gpu',
      '--ignore-gpu-blocklist',
      '--use-angle=d3d11',
      '--enable-features=Vulkan',
    ],
  },
];

const server = createServer((_request, response) => {
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  response.end(html);
});
await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
const address = server.address();
const url = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/`;

const report = {
  generatedAt: new Date().toISOString(),
  platform: process.platform,
  url,
  attempts: [],
};
for (const attempt of attempts) {
  let browser;
  try {
    const start = performance.now();
    browser = await chromium.launch({ headless: true, args: attempt.args });
    const page = await browser.newPage();
    page.setDefaultTimeout(15_000);
    page.on('pageerror', (error) =>
      console.error(`[${attempt.name}] page error: ${error.message}`),
    );
    await page.goto(url, { waitUntil: 'load', timeout: 15_000 });
    const probe = await Promise.race([
      page.evaluate(() => globalThis.__probeGpu()),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('probe timed out after 15 s')), 15_000),
      ),
    ]);
    report.attempts.push({
      name: attempt.name,
      launchMs: +(performance.now() - start).toFixed(1),
      ...probe,
    });
  } catch (error) {
    report.attempts.push({
      name: attempt.name,
      launchMs: null,
      webgpu: null,
      adapter: null,
      device: false,
      timings: null,
      error: String(error && error.message ? error.message : error),
    });
  } finally {
    await browser?.close().catch(() => undefined);
  }
}
server.close();
const text = JSON.stringify(report, null, 2);
if (outPath) {
  const target = resolve(outPath);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, `${text}\n`);
}
console.log(text);
