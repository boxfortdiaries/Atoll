#!/usr/bin/env node
// Cel bow-wake spot check for build 2026.10.04-cel-waves.3 (gate 4).
// Reports, with numbers:
//  - foam strength / wake length / core+halo widths / heap at rest, half, full speed
//    (CPU mirror of the WATER_FS dials, read at atomically-set hull speeds);
//  - rendered foam-white coverage in a centre crop at the same three speeds
//    (actual pixels off the game's own GL canvas, so "invisible at rest" and
//    "boldest at full speed" are measured, not just derived);
//  - frame-to-frame foam-mask stability at constant speed (no binary popping);
//  - bow-wave height sample parity: forward-Gerstner drawn height vs inverted
//    CPU waveH at the displaced point (worst case probed inside the eyewall);
//  - storm lamp still exactly off in clear weather and on in a storm.
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';

const CHROME = process.env.CHROME_BIN || '/opt/meta-chromium/chrome';
const candidate = process.argv.slice(2).find(arg => !arg.startsWith('--')) || 'index.html';
const wait = ms => new Promise(r => setTimeout(r, ms));

class Cdp {
  constructor(url) { this.url = url; this.ws = null; this.nextId = 1; this.pending = new Map(); }
  async open() {
    this.ws = new WebSocket(this.url);
    this.ws.addEventListener('message', event => {
      const msg = JSON.parse(String(event.data));
      if (!msg.id || !this.pending.has(msg.id)) return;
      const { resolve: done, reject } = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message)); else done(msg.result);
    });
    await new Promise((resolveOpen, reject) => {
      this.ws.addEventListener('open', resolveOpen, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
  }
  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolveSend, reject) => {
      this.pending.set(id, { resolve: resolveSend, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  close() { if (this.ws) this.ws.close(); }
}

async function launchPage(url) {
  const profile = await mkdtemp(join(tmpdir(), 'atoll-bow-wake-'));
  const chrome = spawn(CHROME, [
    '--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--mute-audio', '--no-proxy-server', '--allow-file-access-from-files',
    '--remote-debugging-port=0', '--remote-allow-origins=*', '--window-size=390,844',
    '--force-device-scale-factor=1', '--use-gl=angle', '--use-angle=swiftshader-webgl', '--enable-unsafe-swiftshader',
    `--user-data-dir=${profile}`, url
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '', devtoolsResolved = false;
  const browserWs = await new Promise((resolveWs, reject) => {
    const timer = setTimeout(() => reject(new Error('Chrome did not expose DevTools in time.\n' + stderr)), 12000);
    chrome.stderr.on('data', chunk => {
      stderr += chunk.toString();
      const match = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match && !devtoolsResolved) { devtoolsResolved = true; clearTimeout(timer); resolveWs(match[1]); }
    });
    chrome.once('error', error => { clearTimeout(timer); reject(error); });
    chrome.once('exit', code => { if (code !== null && !devtoolsResolved) { clearTimeout(timer); reject(new Error(`Chrome exited with ${code}.\n${stderr}`)); } });
  });
  const devtools = new URL(browserWs);
  const base = `http://${devtools.hostname}:${devtools.port}`;
  let target;
  for (let attempt = 0; attempt < 60; attempt++) {
    const targets = await fetch(base + '/json/list').then(r => r.json());
    target = targets.find(item => item.type === 'page' && item.url.startsWith(url.split('#')[0]));
    if (target) break;
    await wait(100);
  }
  if (!target) throw new Error('Could not find the candidate page target.');
  const cdp = new Cdp(target.webSocketDebuggerUrl);
  await cdp.open();
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  return { cdp, close: async () => { cdp.close(); chrome.kill('SIGTERM'); await wait(150); await rm(profile, { recursive: true, force: true }); } };
}

async function evaluate(cdp, expression) {
  const result = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) {
    const text = result.exceptionDetails.exception?.description || result.exceptionDetails.text;
    throw new Error(text);
  }
  return result.result.value;
}

const probeSource = `
(async () => {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const waitFrames = count => new Promise(resolveFrames => {
    let remaining = count;
    const step = () => { if (--remaining <= 0) resolveFrames(); else requestAnimationFrame(step); };
    requestAnimationFrame(step);
  });
  const out = { failures: [] };
  if (!window.AtollTest || !window.AtollBuildInfo) { out.failures.push('AtollTest/AtollBuildInfo missing'); return out; }
  out.version = window.AtollBuildInfo.version;

  // ---- clear weather baseline (unmatched scenario name parks every cell far away)
  window.AtollTest.setWeatherScenario('calm-baseline');
  let lampClear = window.AtollTest.stormLamp();
  for (let i = 0; i < 40 && lampClear.level !== 0; i++) { await sleep(400); lampClear = window.AtollTest.stormLamp(); }
  out.lampClear = { level: lampClear.level, target: lampClear.target, on: lampClear.on };
  if (lampClear.level !== 0 || lampClear.target !== 0) out.failures.push('storm lamp not exactly off in clear weather (level=' + lampClear.level + ', target=' + lampClear.target + ')');

  // ---- pin the tug: fixed pose in open water facing +z (away from the haven),
  // speed set every frame, so rendered foam is measured at an exact constant
  // hull speed.
  const pin = { x: boat.x, z: boat.z, h: 0 };
  window.__wakePin = { speed: 0 };
  (function pinLoop() {
    const p = window.__wakePin;
    if (!p) return;
    boat.x = pin.x; boat.z = pin.z; boat.heading = pin.h; boat.speed = p.speed;
    requestAnimationFrame(pinLoop);
  })();

  const cropOf = (w, h) => ({ x0: Math.floor(w * 0.22), x1: Math.floor(w * 0.78), y0: Math.floor(h * 0.30), y1: Math.floor(h * 0.78) });
  const framePixels = () => {
    render();
    const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
    const px = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    return { px, w, h };
  };
  // Frozen-time wake measurement: render() eases the chase camera a fixed step
  // per call, so first settle it with repeated renders; then the baseline
  // (speed 0) and test renders inside one synchronous block share wave phase,
  // camera and weather exactly, and every whitened pixel is the bow wake's
  // own contribution.
  const whitenedByWake = speed => {
    boat.speed = 0;
    for (let i = 0; i < 120; i++) render();
    const a = framePixels();
    boat.speed = speed;
    const b = framePixels();
    boat.speed = 0;
    const { x0, x1, y0, y1 } = cropOf(a.w, a.h);
    let white = 0, total = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * a.w + x) * 4;
        total++;
        const lumA = (a.px[i] + a.px[i + 1] * 2 + a.px[i + 2]) / 4;
        const lumB = (b.px[i] + b.px[i + 1] * 2 + b.px[i + 2]) / 4;
        if (lumB - lumA > 26) white++;
      }
    }
    return white / total;
  };
  // Real-time pale-foam mask for the frame-to-frame stability run.
  const paleMask = () => {
    const f = framePixels();
    const { x0, x1, y0, y1 } = cropOf(f.w, f.h);
    const mask = new Uint8Array(f.w * f.h);
    let white = 0, total = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * f.w + x) * 4;
        total++;
        const r = f.px[i], g = f.px[i + 1], b = f.px[i + 2];
        const lum = (r + g * 2 + b) / 4;
        if (lum >= 150 && Math.max(r, g, b) - Math.min(r, g, b) <= 110 && g >= r - 10) { mask[y * f.w + x] = 1; white++; }
      }
    }
    return { mask, frac: white / total };
  };

  // ---- dials + rendered wake coverage at rest / half / full speed
  out.dials = {};
  for (const [label, speed] of [['rest', 0], ['half', 3.5], ['full', 7]]) {
    boat.speed = speed;
    const d = window.AtollTest.bowWake();
    window.__wakePin.speed = speed;
    await sleep(700);
    const cov = whitenedByWake(speed);
    out.dials[label] = { setSpeed: speed, readSpeed: d.speed, strength: d.strength, length: d.length,
      coreWidth: d.coreWidth, haloWidth: d.haloWidth, heap: d.heap, foamCoverage: cov };
  }
  const d0 = out.dials.rest, dH = out.dials.half, dF = out.dials.full;
  if (d0.strength !== 0 || d0.heap !== 0) out.failures.push('bow wake not invisible at rest (strength=' + d0.strength + ')');
  if (!(dH.strength > 0 && dH.strength < dF.strength)) out.failures.push('strength does not build with speed: ' + JSON.stringify([d0.strength, dH.strength, dF.strength]));
  if (!(dH.length > d0.length && dF.length > dH.length)) out.failures.push('length does not grow with speed: ' + JSON.stringify([d0.length, dH.length, dF.length]));
  if (!(dF.foamCoverage > dH.foamCoverage && dH.foamCoverage > d0.foamCoverage)) out.failures.push('rendered foam coverage not monotonic in speed: ' + JSON.stringify([d0.foamCoverage, dH.foamCoverage, dF.foamCoverage]));
  if (d0.foamCoverage > 0.01) out.failures.push('rendered foam visible at rest: coverage=' + d0.foamCoverage);

  // ---- frame-to-frame foam-mask stability at constant speed (no binary popping)
  window.__wakePin.speed = 4.2;
  await sleep(600);
  const frames = [];
  for (let i = 0; i < 3; i++) { frames.push(paleMask()); await sleep(240); }
  out.stability = [];
  out.stabilityCoverage = frames.map(f => f.frac);
  for (let i = 1; i < frames.length; i++) {
    const a = frames[i - 1], b = frames[i];
    let flips = 0;
    for (let k = 0; k < a.mask.length; k++) { if (a.mask[k] !== b.mask[k]) flips++; }
    out.stability.push(flips / a.mask.length);
  }
  const maxFlip = Math.max(...out.stability);
  if (Math.min(...out.stabilityCoverage) < 0.0005) out.failures.push('stability mask implausibly empty at speed 4.2: ' + JSON.stringify(out.stabilityCoverage));
  if (maxFlip > 0.05) out.failures.push('foam mask flips too much frame-to-frame at constant speed: ' + maxFlip);

  window.__wakePin = null;
  boat.speed = 0;

  // ---- Gerstner sample parity at the bow (drawn vs CPU height), worst case in the eyewall
  window.AtollTest.setWeatherScenario('eyewall');
  await sleep(900);
  let maxErr = 0; const samples = [];
  for (const [gx, gz] of [[2, 4], [-6, 11], [9, -3], [-13, -8], [16, 14], [0, 22]]) {
    const p = window.AtollTest.gerstnerPoint(gx, gz);
    const h = window.AtollTest.waveHeight(p.x, p.z);
    const err = Math.abs(h - p.y);
    samples.push({ gx, gz, drawnY: p.y, cpuY: h, err });
    if (err > maxErr) maxErr = err;
  }
  const bw = window.AtollTest.bowWake();
  out.parity = { maxErr, samples, bowWaveHeight: bw.bowWaveHeight, ampSum: window.AtollTest.waterDiag().ampSum };
  if (maxErr > 0.0015) out.failures.push('CPU/drawn Gerstner parity too large: ' + maxErr);

  // ---- storm lamp on in a storm
  window.AtollTest.setWeatherScenario('severe');
  await sleep(2200);
  const lampStorm = window.AtollTest.stormLamp();
  out.lampStorm = { level: lampStorm.level, target: lampStorm.target, on: lampStorm.on };
  if (!(lampStorm.level > 0.05 && lampStorm.target > 0)) out.failures.push('storm lamp did not come on in storm (level=' + lampStorm.level + ', target=' + lampStorm.target + ')');
  window.AtollTest.setWeatherScenario('calm-baseline');
  // lanternGlow decays exponentially and snaps to exactly 0 below 0.004; poll for it.
  let lampAfter = window.AtollTest.stormLamp();
  for (let i = 0; i < 40 && lampAfter.level !== 0; i++) { await sleep(400); lampAfter = window.AtollTest.stormLamp(); }
  out.lampAfterClear = { level: lampAfter.level, target: lampAfter.target };
  if (lampAfter.level !== 0) out.failures.push('storm lamp did not return to exactly off after storm (level=' + lampAfter.level + ')');

  return out;
})()`;

let page;
try {
  const url = pathToFileURL(resolve(candidate)).href;
  page = await launchPage(url);
  for (let i = 0; i < 300; i++) {
    const ready = await evaluate(page.cdp, `Boolean(window.AtollTest && window.AtollBuildInfo && document.readyState === 'complete')`);
    if (ready) break;
    if (i === 299) throw new Error('Candidate did not expose AtollBuildInfo and AtollTest in time.');
    await wait(100);
  }
  const r = await evaluate(page.cdp, probeSource);
  const pct = v => (v * 100).toFixed(2) + '%';
  console.log('bow-wake spot check — build ' + r.version);
  for (const label of ['rest', 'half', 'full']) {
    const d = r.dials[label];
    console.log('  - ' + label + ' speed (' + d.setSpeed + '): strength=' + d.strength.toFixed(3) +
      ', length=' + d.length.toFixed(2) + ', coreW=' + d.coreWidth.toFixed(3) + ', haloW=' + d.haloWidth.toFixed(3) +
      ', heap=' + d.heap.toFixed(3) + ', rendered foam coverage=' + pct(d.foamCoverage));
  }
  console.log('  - foam mask flip per ~0.24s at constant speed 4.2: ' + r.stability.map(pct).join(', ') + ' (mask coverage ' + r.stabilityCoverage.map(pct).join(', ') + ')');
  console.log('  - Gerstner parity in eyewall: max |drawn-cpu| = ' + r.parity.maxErr.toFixed(5) + ' (ampSum=' + r.parity.ampSum.toFixed(3) + ', bow wave height=' + r.parity.bowWaveHeight.toFixed(3) + ')');
  console.log('  - storm lamp: clear level=' + r.lampClear.level + ' target=' + r.lampClear.target +
    ' | storm level=' + r.lampStorm.level.toFixed(3) + ' target=' + r.lampStorm.target.toFixed(3) +
    ' | back-to-clear level=' + r.lampAfterClear.level);
  if (r.failures.length) {
    console.error('FAIL bow-wake spot check');
    for (const f of r.failures) console.error('  - ' + f);
    process.exitCode = 1;
  } else {
    console.log('PASS bow-wake spot check');
  }
} catch (error) {
  console.error('CHECK ERROR: ' + (error && error.stack ? error.stack : error));
  process.exitCode = 1;
} finally {
  if (page) await page.close();
}
