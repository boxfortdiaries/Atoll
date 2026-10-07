#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';

const CHROME = process.env.CHROME_BIN || '/opt/meta-chromium/chrome';
const args = process.argv.slice(2);
const candidateArg = args.find(arg => !arg.startsWith('--')) || 'index.html';
const prove = args.includes('--prove');
const wait = ms => new Promise(resolveWait => setTimeout(resolveWait, ms));

async function serveCandidate(candidate) {
  if (/^https?:\/\//i.test(candidate)) return { url: candidate, close: async () => {} };
  const file = resolve(candidate);
  return { url: pathToFileURL(file).href, close: async () => {} };
}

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
  const profile = await mkdtemp(join(tmpdir(), 'atoll-one-thumb-'));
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
      if (match && !devtoolsResolved) {
        devtoolsResolved = true;
        clearTimeout(timer);
        resolveWs(match[1]);
      }
    });
    chrome.once('error', error => { clearTimeout(timer); reject(error); });
    chrome.once('exit', code => {
      if (code !== null && !devtoolsResolved) {
        clearTimeout(timer);
        reject(new Error(`Chrome exited with ${code}.\n${stderr}`));
      }
    });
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
  return {
    cdp,
    close: async () => {
      cdp.close();
      chrome.kill('SIGTERM');
      await wait(150);
      await rm(profile, { recursive: true, force: true });
    }
  };
}

async function evaluate(cdp, expression) {
  const result = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) {
    const text = result.exceptionDetails.exception?.description || result.exceptionDetails.text;
    throw new Error(text);
  }
  return result.result.value;
}

const suiteSource = `
(async () => {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const waitFrames = count => new Promise(resolveFrames => {
    let remaining = count;
    const step = () => { if (--remaining <= 0) resolveFrames(); else requestAnimationFrame(step); };
    requestAnimationFrame(step);
  });
  const failures = [];
  const details = [];
  const canvas = document.getElementById('gl');
  const angleDistance = (a, b) => {
    let d = a - b;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    return Math.abs(d);
  };
  const pointer = (target, type, id, x, y) => target.dispatchEvent(new PointerEvent(type, {
    bubbles: true, cancelable: true, pointerId: id, pointerType: 'touch', isPrimary: id % 2 === 1,
    clientX: x, clientY: y, button: 0, buttons: type === 'pointerup' ? 0 : 1
  }));
  const drag = async (x1, y1, x2, y2, id, hold = 720, activeFrames = 40) => {
    pointer(canvas, 'pointerdown', id, x1, y1);
    // Yield one animation frame before the move. Real touch hardware never delivers
    // down and drag at the same JavaScript timestamp, and this removes startup/JIT
    // scheduling from what is meant to be a steering behavior probe.
    await waitFrames(1);
    pointer(canvas, 'pointermove', id, x2, y2);
    // Require both wall time and simulation frames. A shader-compilation stall may
    // consume wall time without advancing boat physics; frame count cannot.
    await Promise.all([sleep(hold), waitFrames(activeFrames)]);
    pointer(canvas, 'pointerup', id, x2, y2);
    await waitFrames(6);
  };
  const pinchAt = async (y, idBase) => {
    pointer(canvas, 'pointerdown', idBase, innerWidth * .38, y);
    pointer(canvas, 'pointerdown', idBase + 1, innerWidth * .62, y);
    pointer(canvas, 'pointermove', idBase, innerWidth * .22, y);
    pointer(canvas, 'pointermove', idBase + 1, innerWidth * .78, y);
    await sleep(90);
    pointer(canvas, 'pointerup', idBase, innerWidth * .22, y);
    pointer(canvas, 'pointerup', idBase + 1, innerWidth * .78, y);
    await sleep(100);
  };
  const doubleTap = async (target, x, y, idBase) => {
    for (let i = 0; i < 2; i++) {
      pointer(target, 'pointerdown', idBase, x, y);
      pointer(target, 'pointerup', idBase, x, y);
    }
    await sleep(30);
  };
  if (!window.AtollBuildInfo || !window.AtollTest) return { failures: ['build marker or AtollTest hook is missing'], details };
  const requiredFeatures = ['locked-chase-camera', 'tap-drag-anywhere-to-drive', 'pinch-anywhere-to-zoom', 'double-tap-zoom-only-reset', 'gesture-kind-detection', 'hud-touch-ownership', 'scripted-cutscene-camera-exemption', 'scripted-quest-mail-check', 'quest-map-layout-safe', 'quest-destination-chart-markers', 'session-only-shipyard-upgrades', 'engine-cargo-sonar-rod-tracks', 'scripted-upgrade-purchase-check'];
  for (const feature of requiredFeatures) if (!window.AtollBuildInfo.features.includes(feature)) failures.push('build marker missing feature: ' + feature);
  if (window.AtollTest.snapshot().gestureModel !== 'kind-not-region') failures.push('law 2: runtime does not report the gesture-kind model');

  // Let first-frame shader compilation and JIT work settle before measuring input.
  // This is not part of the pass criterion; it prevents startup cost from stealing
  // the wall-clock hold while the physics loop has barely advanced.
  await waitFrames(24);

  // Law 1: steering turns the tug and the locked chase yaw follows its heading.
  window.AtollTest.reset();
  await waitFrames(8);
  const start = window.AtollTest.snapshot();
  await drag(innerWidth * .40, innerHeight * .48, innerWidth * .78, innerHeight * .48, 101, 1800);
  await sleep(320);
  const steered = window.AtollTest.snapshot();
  const headingTurn = angleDistance(steered.boat.heading, start.boat.heading);
  const followError = angleDistance(steered.camera.yaw, steered.expectedCameraYaw);
  details.push({ law: 1, headingTurn, followError });
  if (headingTurn < .045) failures.push('law 1: tap-drag steering did not turn the tug');
  if (followError > .20) failures.push('law 1: chase-camera yaw did not follow tug heading');

  // Law 1 scripted-cutscene exemption: authored framing is permitted only while
  // non-interactive, and play-surface drive/zoom gestures must be rejected.
  window.AtollTest.reset();
  window.AtollTest.setWaterspoutDistance(.2);
  await waitFrames(5);
  const cutsceneBefore = window.AtollTest.snapshot();
  const cutsceneZoom = cutsceneBefore.camera.zoomTarget;
  await drag(innerWidth * .40, innerHeight * .48, innerWidth * .75, innerHeight * .48, 151, 120, 6);
  await pinchAt(innerHeight * .52, 161);
  const cutsceneAfter = window.AtollTest.snapshot();
  details.push({ law: 1, mode: 'scripted-cutscene', activeBefore: cutsceneBefore.cutsceneActive, activeAfter: cutsceneAfter.cutsceneActive, throttle: cutsceneAfter.drive.throttle, zoomDelta: Math.abs(cutsceneAfter.camera.zoomTarget - cutsceneZoom) });
  if (!cutsceneBefore.cutsceneActive || !cutsceneAfter.cutsceneActive) failures.push('law 1: scripted-cutscene exemption could not be exercised');
  if (cutsceneAfter.drive.throttle !== 0) failures.push('law 1: drive input was accepted during scripted cutscene');
  if (Math.abs(cutsceneAfter.camera.zoomTarget - cutsceneZoom) > .012) failures.push('law 1: camera gesture was accepted during scripted cutscene');
  window.AtollTest.reset();

  // Law 2: single-finger drags drive from separated upper and lower locations.
  for (const [label, y, id] of [['upper', innerHeight * .28, 201], ['lower', innerHeight * .84, 211]]) {
    window.AtollTest.reset();
    await waitFrames(5);
    const before = window.AtollTest.snapshot();
    await drag(innerWidth * .43, y, innerWidth * .64, y, id, 650);
    const after = window.AtollTest.snapshot();
    const moved = Math.hypot(after.boat.x - before.boat.x, after.boat.z - before.boat.z);
    details.push({ law: 2, gesture: label + '-surface-drag', moved, heading: angleDistance(after.boat.heading, before.boat.heading), throttleAfterRelease: after.drive.throttle });
    if (moved < .05) failures.push('law 2: ' + label + ' play-surface tap-drag did not drive the tug');
    if (after.drive.throttle !== 0) failures.push('law 2: ' + label + ' play-surface release left throttle engaged');
  }

  // Pinch zoom works regardless of screen position and changes distance only.
  for (const [label, y, id] of [['upper', innerHeight * .26, 301], ['lower', innerHeight * .84, 311]]) {
    window.AtollTest.reset();
    await waitFrames(5);
    const before = window.AtollTest.snapshot();
    await pinchAt(y, id);
    const after = window.AtollTest.snapshot();
    const zoomDelta = Math.abs(after.camera.zoomTarget - before.camera.zoomTarget);
    const poseDelta = Math.max(angleDistance(after.camera.yaw, before.camera.yaw), Math.abs(after.camera.pitch - before.camera.pitch));
    const boatDelta = Math.hypot(after.boat.x - before.boat.x, after.boat.z - before.boat.z);
    details.push({ law: 2, gesture: label + '-surface-pinch', zoomDelta, poseDelta, boatDelta, throttle: after.drive.throttle });
    if (zoomDelta < .08) failures.push('law 2: ' + label + ' play-surface pinch did not zoom');
    if (poseDelta > .012) failures.push('law 2: ' + label + ' play-surface pinch changed camera yaw or pitch');
    if (boatDelta > .018 || after.drive.throttle !== 0) failures.push('law 2: ' + label + ' play-surface pinch also drove the tug');
  }

  // Double-tap resets zoom only from separated locations and never moves the tug.
  for (const [label, y, id] of [['upper', innerHeight * .31, 401], ['lower', innerHeight * .82, 411]]) {
    const resetState = window.AtollTest.reset();
    const expectedDefaultZoom = resetState.camera.defaultZoom;
    await pinchAt(innerHeight * .48, id + 40);
    const before = window.AtollTest.snapshot();
    await doubleTap(canvas, innerWidth * .70, y, id);
    await sleep(120);
    const after = window.AtollTest.snapshot();
    const poseDelta = Math.max(angleDistance(after.camera.yaw, before.camera.yaw), Math.abs(after.camera.pitch - before.camera.pitch));
    const boatDelta = Math.hypot(after.boat.x - before.boat.x, after.boat.z - before.boat.z);
    details.push({ law: 2, gesture: label + '-surface-double-tap', zoom: after.camera.zoomTarget, expectedDefaultZoom, poseDelta, boatDelta, throttle: after.drive.throttle });
    if (Math.abs(after.camera.zoomTarget - expectedDefaultZoom) > .012) failures.push('law 2: ' + label + ' play-surface double-tap did not reset zoom');
    if (poseDelta > .012) failures.push('law 2: ' + label + ' play-surface double-tap changed camera yaw or pitch');
    if (boatDelta > .018 || after.drive.throttle !== 0) failures.push('law 2: ' + label + ' play-surface double-tap moved the tug');
  }

  // Law 3: representative settings, chart, autopilot and fishing controls own touches.
  const controls = [
    ['settings', document.getElementById('settingsBtn')],
    ['sea-chart', document.getElementById('mapPanel')],
    ['autopilot', document.getElementById('autopilotStatus')],
    ['fishing', document.getElementById('strikebtn')]
  ];
  document.getElementById('autopilotStatus').classList.add('show', 'cancelable');
  document.getElementById('strikebtn').style.display = 'block';
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  for (let i = 0; i < controls.length; i++) {
    const [label, control] = controls[i];
    window.AtollTest.reset();
    const rect = control.getBoundingClientRect();
    const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
    const before = window.AtollTest.snapshot();
    pointer(control, 'pointerdown', 501 + i, x, y);
    pointer(control, 'pointermove', 501 + i, x + 34, y + 8);
    await sleep(140);
    pointer(control, 'pointerup', 501 + i, x + 34, y + 8);
    await sleep(70);
    const after = window.AtollTest.snapshot();
    const moved = Math.hypot(after.boat.x - before.boat.x, after.boat.z - before.boat.z);
    details.push({ law: 3, control: label, moved, throttle: after.drive.throttle });
    if (moved > .012 || after.drive.throttle !== 0) failures.push('law 3: ' + label + ' touch leaked into driving');
  }

  // A control double-tap must not leak into the play-surface zoom reset.
  window.AtollTest.reset();
  await pinchAt(innerHeight * .52, 601);
  const settings = document.getElementById('settingsBtn');
  const settingsRect = settings.getBoundingClientRect();
  const beforeControlDouble = window.AtollTest.snapshot();
  await doubleTap(settings, settingsRect.left + settingsRect.width / 2, settingsRect.top + settingsRect.height / 2, 621);
  const afterControlDouble = window.AtollTest.snapshot();
  const controlZoomDelta = Math.abs(afterControlDouble.camera.zoomTarget - beforeControlDouble.camera.zoomTarget);
  details.push({ law: 3, control: 'settings-double-tap', controlZoomDelta });
  if (controlZoomDelta > .012) failures.push('law 3: HUD double-tap leaked into zoom reset');

  // Expanded-chart layout gate: populate the largest supported quest/mail summary
  // and prove its reflowed footer is disjoint from both the chart canvas and Full Tour.
  const mapWasExpanded = mapExpanded;
  const questList = document.getElementById('questList');
  const previousQuestMarkup = questList.innerHTML;
  const overlapArea = (a, b) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
    Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  try {
    setMapExpanded(true);
    questList.innerHTML = '<strong>QUESTS</strong><span>Visit Long Shoal, Widow Crags, Morrow Light · 0/3</span><span>Deliver mail to Farthing Quay · 0/1</span><span class="mail-line">✉ 5 bundles aboard → Coconut Reach, Farthing Quay</span>';
    await waitFrames(4);
    const chartRect = document.getElementById('mapStage').getBoundingClientRect();
    const questRect = questList.getBoundingClientRect();
    const tourRect = document.getElementById('fullTourBtn').getBoundingClientRect();
    const panelRect = document.getElementById('mapPanel').getBoundingClientRect();
    const chartQuestOverlap = overlapArea(chartRect, questRect);
    const chartTourOverlap = overlapArea(chartRect, tourRect);
    const questTourOverlap = overlapArea(questRect, tourRect);
    const insidePanel = questRect.left >= panelRect.left - 1 && questRect.right <= panelRect.right + 1 &&
      questRect.top >= panelRect.top - 1 && questRect.bottom <= panelRect.bottom + 1 &&
      tourRect.left >= panelRect.left - 1 && tourRect.right <= panelRect.right + 1 &&
      tourRect.top >= panelRect.top - 1 && tourRect.bottom <= panelRect.bottom + 1;
    details.push({ system: 'quest-map-layout', chartQuestOverlap, chartTourOverlap, questTourOverlap, insidePanel,
      chart: { width: chartRect.width, height: chartRect.height }, quest: { width: questRect.width, height: questRect.height } });
    if (chartQuestOverlap > .5) failures.push('quest map layout: quest/mail panel overlaps the map canvas');
    if (chartTourOverlap > .5) failures.push('quest map layout: Full Tour overlaps the map canvas');
    if (questTourOverlap > .5) failures.push('quest map layout: quest/mail panel overlaps Full Tour');
    if (!insidePanel) failures.push('quest map layout: footer content escapes the expanded chart panel');
  } catch (error) {
    failures.push('quest map layout: assertion errored: ' + String(error && error.message ? error.message : error));
  } finally {
    questList.innerHTML = previousQuestMarkup;
    setMapExpanded(mapWasExpanded);
    await waitFrames(2);
  }

  // Quest-and-mail gate: exercise the production quest, pickup, delivery, payout,
  // and progress functions in one deterministic run. The page is fresh for every
  // check, and this block still restores every touched value before returning so
  // the gate never leaves gameplay state behind.
  const questMailState = {
    coins,
    activeQuests: activeQuests.slice(),
    mailHold: mailHold.map(bundle => ({ ...bundle })),
    boat: { x: boat.x, z: boat.z, speed: boat.speed },
    activeLandingAction,
    origin: null
  };
  let questMailDetail = { system: 'quest-mail' };
  try {
    activeQuests.splice(0, activeQuests.length);
    mailHold.splice(0, mailHold.length);
    const origin = dockIslands[0];
    questMailState.origin = {
      name: origin.name,
      questRound: questRounds[origin.name],
      questOffers: questOfferSlots[origin.name],
      mailRound: mailRounds[origin.name],
      mailOffer: mailOffers[origin.name]
    };
    const offer = getMailOffer(origin);
    let quest = null;
    for (let round = 0; round < 4096; round++) {
      const candidate = makeQuestOffer(origin, round, 0);
      if (candidate.type === 'mail' && candidate.destination === offer.destination) {
        quest = candidate;
        break;
      }
    }
    if (!quest) throw new Error('could not generate a deterministic mail quest matching the dock mail route');

    questOfferSlots[origin.name] = [quest];
    questRounds[origin.name] = quest.round;
    boat.x = origin.x;
    boat.z = origin.z;
    boat.speed = 0;

    const coinsBefore = coins;
    const progressBefore = quest.progress;
    const accepted = acceptQuest(availableQuestOffer(origin));
    const pickedUp = pickupMail(origin);
    const bundle = mailHold.find(candidate => candidate.from === origin.name && candidate.destination === offer.destination);
    const destination = dockIslands.find(island => island.name === offer.destination);
    const delivered = Boolean(destination && deliverMail(destination));
    const progressAfter = quest.progress;
    const coinDelta = coins - coinsBefore;
    const expectedCoinDelta = offer.payout + quest.reward;
    const questCompleted = !activeQuests.includes(quest);

    questMailDetail = {
      system: 'quest-mail',
      origin: origin.name,
      destination: offer.destination,
      accepted,
      pickedUp,
      delivered,
      progressBefore,
      progressAfter,
      questCompleted,
      mailPayout: offer.payout,
      questReward: quest.reward,
      coinDelta,
      expectedCoinDelta
    };
    if (!dockIslands.includes(origin)) failures.push('quest/mail loop: quest giver was not an island dock');
    if (!accepted) failures.push('quest/mail loop: island-dock quest was not accepted');
    if (!pickedUp || !bundle) failures.push('quest/mail loop: mail was not picked up at the quest dock');
    if (!delivered) failures.push('quest/mail loop: mail was not delivered at its destination island');
    if (progressAfter <= progressBefore) failures.push('quest/mail loop: delivery did not advance quest progress');
    if (!questCompleted) failures.push('quest/mail loop: completed mail quest remained active');
    if (coinDelta !== expectedCoinDelta || coinDelta <= 0) failures.push('quest/mail loop: delivery and quest coins were not paid out');
  } catch (error) {
    questMailDetail.error = String(error && error.message ? error.message : error);
    failures.push('quest/mail loop: scripted run errored: ' + questMailDetail.error);
  } finally {
    activeQuests.splice(0, activeQuests.length, ...questMailState.activeQuests);
    mailHold.splice(0, mailHold.length, ...questMailState.mailHold);
    coins = questMailState.coins;
    boat.x = questMailState.boat.x;
    boat.z = questMailState.boat.z;
    boat.speed = questMailState.boat.speed;
    activeLandingAction = questMailState.activeLandingAction;
    if (questMailState.origin) {
      questRounds[questMailState.origin.name] = questMailState.origin.questRound;
      questOfferSlots[questMailState.origin.name] = questMailState.origin.questOffers;
      mailRounds[questMailState.origin.name] = questMailState.origin.mailRound;
      mailOffers[questMailState.origin.name] = questMailState.origin.mailOffer;
    }
    updateHUD();
    updateQuestList();
    drawMap(true);
  }
  details.push(questMailDetail);

  // Shipyard gate: buy a real production upgrade, prove the coins are spent and its
  // gameplay value changes, then restore all session state. This intentionally uses
  // the same purchase function as the shipyard button rather than a test-only setter.
  const upgradeState = { coins, tiers: { ...upgradeTiers } };
  let upgradeDetail = { system: 'shipyard-upgrade' };
  try {
    for (const key of upgradeKeys) upgradeTiers[key] = 0;
    coins = UPGRADE_DEFS.engine.costs[0];
    const before = upgradeSnapshot();
    const bought = purchaseUpgrade('engine', true);
    const after = upgradeSnapshot();
    const spent = UPGRADE_DEFS.engine.costs[0] - coins;
    renderShipyard();
    const rows = document.querySelectorAll('.upgrade-row').length;
    const voyageCopy = document.querySelector('.shipyard-meta span')?.textContent || '';
    upgradeDetail = {
      system: 'shipyard-upgrade', bought, spent, tierBefore: before.tiers.engine, tierAfter: after.tiers.engine,
      speedBefore: before.engineTopSpeed, speedAfter: after.engineTopSpeed, rows, voyageCopy
    };
    if (!bought) failures.push('shipyard upgrade: engine tier could not be purchased');
    if (spent !== UPGRADE_DEFS.engine.costs[0]) failures.push('shipyard upgrade: purchase did not spend the listed coin cost');
    if (after.tiers.engine !== before.tiers.engine + 1) failures.push('shipyard upgrade: purchase did not advance the engine tier');
    if (!(after.engineTopSpeed > before.engineTopSpeed)) failures.push('shipyard upgrade: purchased engine tier did not increase top speed');
    if (rows !== 4) failures.push('shipyard upgrade: all four upgrade tracks are not rendered');
    if (!/last this voyage/i.test(voyageCopy)) failures.push('shipyard upgrade: session-only reset notice is missing');
  } catch (error) {
    upgradeDetail.error = String(error && error.message ? error.message : error);
    failures.push('shipyard upgrade: scripted purchase errored: ' + upgradeDetail.error);
  } finally {
    coins = upgradeState.coins;
    for (const key of upgradeKeys) upgradeTiers[key] = upgradeState.tiers[key];
    updateHUD();
    renderShipyard();
  }
  details.push(upgradeDetail);

  return { version: window.AtollBuildInfo.version, features: [...window.AtollBuildInfo.features], failures, details };
})()`;

const brokenProbeSource = `
(async () => {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const canvas = document.getElementById('gl');
  const pointer = (type, id, x, y) => canvas.dispatchEvent(new PointerEvent(type, {
    bubbles: true, cancelable: true, pointerId: id, pointerType: 'touch', isPrimary: true,
    clientX: x, clientY: y, button: 0, buttons: type === 'pointerup' ? 0 : 1
  }));
  window.AtollTest.reset();
  window.AtollTest.installDeliberateZoneRegression();
  await sleep(70);
  const before = window.AtollTest.snapshot();
  const y = innerHeight * .25;
  pointer('pointerdown', 909, innerWidth * .40, y);
  pointer('pointermove', 909, innerWidth * .70, y);
  await sleep(650);
  pointer('pointerup', 909, innerWidth * .70, y);
  await sleep(100);
  const after = window.AtollTest.snapshot();
  const moved = Math.hypot(after.boat.x - before.boat.x, after.boat.z - before.boat.z);
  window.AtollTest.clearDeliberateZoneRegression();
  return {
    failures: moved < .05 ? ['law 2: old bottom-30% region gate blocked upper play-surface driving'] : [],
    moved
  };
})()`;

let served, page;
try {
  if (!/^https?:\/\//i.test(candidateArg)) {
    const source = await readFile(resolve(candidateArg), 'utf8');
    const forbidden = ['bottom-30-percent-driving-band', 'upper-70-percent-pinch-zoom', 'DRIVE_BAND_START', 'inDriveBand(', 'inZoomBand('];
    const found = forbidden.filter(token => source.includes(token));
    if (found.length) throw new Error('law 2: old region-model token remains in candidate: ' + found.join(', '));
  }
  served = await serveCandidate(candidateArg);
  page = await launchPage(served.url);
  for (let i = 0; i < 300; i++) {
    const ready = await evaluate(page.cdp, `Boolean(window.AtollTest && window.AtollBuildInfo && document.readyState === 'complete')`);
    if (ready) break;
    if (i === 299) {
      const state = await evaluate(page.cdp, `({ readyState: document.readyState, href: location.href, hasBuild: Boolean(window.AtollBuildInfo), hasTest: Boolean(window.AtollTest) })`);
      throw new Error('Candidate did not expose AtollBuildInfo and AtollTest: ' + JSON.stringify(state));
    }
    await wait(100);
  }

  const fixed = await evaluate(page.cdp, suiteSource);
  if (fixed.failures.length) {
    console.error('FAIL fixed candidate ' + (fixed.version || '(unknown version)'));
    for (const failure of fixed.failures) console.error('  - ' + failure);
    console.error(JSON.stringify(fixed.details, null, 2));
    process.exitCode = 1;
  } else {
    const steering = fixed.details.find(detail => detail.law === 1) || {};
    console.log('PASS fixed candidate ' + fixed.version);
    console.log('  - law 1: chase yaw follows steering (headingTurn=' + Number(steering.headingTurn || 0).toFixed(6) + ', followError=' + Number(steering.followError || 0).toFixed(6) + '); scripted cutscene blocks drive and camera input');
    console.log('  - law 2: tap-drag, pinch, and zoom-only double-tap are recognized by gesture kind anywhere');
    console.log('  - law 3: HUD controls retain touch ownership');
    const questLayout = fixed.details.find(detail => detail.system === 'quest-map-layout') || {};
    console.log('  - quest map layout: panel, chart, and Full Tour are disjoint (chart=' + Math.round(questLayout.chart?.width || 0) + '×' + Math.round(questLayout.chart?.height || 0) + ')');
    const questMail = fixed.details.find(detail => detail.system === 'quest-mail') || {};
    console.log('  - quest/mail: accepted at ' + questMail.origin + ', delivered to ' + questMail.destination + ', progress ' + questMail.progressBefore + '→' + questMail.progressAfter + ', paid +' + questMail.coinDelta + ' coins');
    const upgrade = fixed.details.find(detail => detail.system === 'shipyard-upgrade') || {};
    console.log('  - shipyard upgrade: engine tier ' + upgrade.tierBefore + '→' + upgrade.tierAfter + ', top speed ' + Number(upgrade.speedBefore || 0).toFixed(1) + '→' + Number(upgrade.speedAfter || 0).toFixed(1) + ', spent ' + upgrade.spent + ' coins');
  }

  if (prove) {
    const broken = await evaluate(page.cdp, brokenProbeSource);
    if (!broken.failures.length) {
      console.error('FAIL proof: deliberately broken old-zone variant was not detected');
      process.exitCode = 1;
    } else {
      console.log('EXPECTED FAIL deliberately broken old-zone variant');
      for (const failure of broken.failures) console.log('  - ' + failure);
      console.log('  - upper-surface movement: ' + broken.moved.toFixed(4));
    }
  }
} catch (error) {
  console.error('CHECK ERROR: ' + (error && error.stack ? error.stack : error));
  process.exitCode = 1;
} finally {
  if (page) await page.close();
  if (served) await served.close();
}
