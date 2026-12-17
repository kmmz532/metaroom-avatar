const EXPRESSION_FADE = 12;
const AUTO_BLINK_CLOSE_SECONDS = 0.075,
  AUTO_BLINK_OPEN_SECONDS = 0.12;
// Indexed random access: every 4.25 s slot contains a seeded primary blink.
const BLINK_SLOT_MS = 4250;
const FIRST_BLINK_MS = 2500;
let localBlinkSeed;
export function getLocalBlinkClock() {
  localBlinkSeed ??= Math.floor(Math.random() * 0x100000000);
  return [localBlinkSeed, Math.floor(performance.now())];
}
export function validateBlinkClock(clock) {
  if (!Array.isArray(clock) || clock.length !== 2) return null;
  const [seed, time] = clock;
  return Number.isInteger(seed) && seed >= 0 && seed <= 0xffffffff &&
    Number.isSafeInteger(time) && time >= 0 ? [seed, time] : null;
}
function randomAt(seed, slot, salt) {
  let x = (seed ^ Math.imul(slot + 1, 0x9e3779b9) ^ salt) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x21f0aaad);
  x = Math.imul(x ^ (x >>> 15), 0x735a2d97);
  return ((x ^ (x >>> 15)) >>> 0) / 0x100000000;
}
function blinkShape(seconds) {
  if (seconds < 0 || seconds >= AUTO_BLINK_CLOSE_SECONDS + AUTO_BLINK_OPEN_SECONDS) return 0;
  if (seconds < AUTO_BLINK_CLOSE_SECONDS) return smoothstep(seconds, 0, AUTO_BLINK_CLOSE_SECONDS);
  return 1 - smoothstep(seconds - AUTO_BLINK_CLOSE_SECONDS, 0, AUTO_BLINK_OPEN_SECONDS);
}
// Sampling is independent of FPS, dropped frames, model loading and previous calls.
export function sampleAutoBlink(seed, timeMs) {
  if (!Number.isFinite(timeMs) || timeMs < FIRST_BLINK_MS) return 0;
  const relative = timeMs - FIRST_BLINK_MS;
  const slot = Math.floor(relative / BLINK_SLOT_MS);
  const offset = relative - slot * BLINK_SLOT_MS;
  const start = randomAt(seed, slot, 0xa511e9b3) * 1750;
  const elapsed = (offset - start) / 1000;
  const primary = blinkShape(elapsed);
  if (randomAt(seed, slot, 0x63d83595) >= 0.12) return primary;
  const second = AUTO_BLINK_CLOSE_SECONDS + AUTO_BLINK_OPEN_SECONDS + 0.2 +
    randomAt(seed, slot, 0xc2b2ae35) * 0.18;
  return Math.max(primary, blinkShape(elapsed - second));
}
export function extrapolateBlinkClock(clock, ageSeconds) {
  if (!clock) return null;
  return [clock[0], clock[1] + Math.max(0, Number.isFinite(ageSeconds) ? ageSeconds : 0) * 1000];
}
const damp = (a, b, k, dt) => a + (b - a) * (1 - Math.exp(-k * dt));
const smoothstep = (x, min, max) => {
  const t = Math.max(0, Math.min(1, (x - min) / (max - min)));
  return t * t * (3 - 2 * t);
};
// 目を細める・閉じる表情を選んでいる間に残す、まばたきの割合。
// まばたきは両目を閉じるため、そのまま重ねると閉じすぎて、まぶたが崩れる
const BLINK_DURING = { wink: 0, blink: 0, joy: 0, angry: 0, sad: 0.7, jito: 0.3 };
// 個別に調節した目の部分も同じ扱いとする
const BLINK_DURING_PART = { wink: 0, winkRight: 0, eyeSmile: 0, eyeAngry: 0, eyeJito: 0.3 };
export function createExpressionController(targets, vrm = null) {
  const manual = new Map(),
    tracked = new Map();
  return {
    update(dt, { expression = null, face = {}, blink = true, blinkClock = null } = {}) {
      const automatic = blink && targets.has('blink') && blinkClock
        ? sampleAutoBlink(blinkClock[0], blinkClock[1]) : 0;
      const values = new Map();
      let blinkRoom = 1;
      targets.forEach((_, id) => {
        const weight = damp(manual.get(id) || 0, id === expression ? 1 : 0, EXPRESSION_FADE, dt);
        manual.set(id, weight);
        const part = Object.hasOwn(face, id) ? face[id] : 0;
        blinkRoom = Math.min(
          blinkRoom,
          1 - (1 - (BLINK_DURING[id] ?? 1)) * weight,
          1 - (1 - (BLINK_DURING_PART[id] ?? 1)) * part
        );
      });
      targets.forEach((bindings, id) => {
        const mw = manual.get(id);
        const tw = damp(tracked.get(id) || 0, Object.hasOwn(face, id) ? face[id] : 0, id === 'blink' ? 35 : 12, dt);
        tracked.set(id, tw);
        const w = id === 'blink' ? Math.max(mw, Math.max(tw, automatic) * blinkRoom) : Math.max(mw, tw);
        if (typeof bindings === 'string') {
          vrm?.expressionManager.setValue(bindings, w);
          return;
        }
        for (const t of bindings) {
          const key = t.mesh.uuid + ':' + t.index,
            v = t.base + (1 - t.base) * w * (t.weight ?? 1);
          if (!values.has(key) || values.get(key).v < v) values.set(key, { t, v });
        }
      });
      for (const { t, v } of values.values()) t.mesh.morphTargetInfluences[t.index] = v;
    }
  };
}
