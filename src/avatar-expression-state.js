import * as THREE from 'three';
import { avatarContext } from './avatar-context.js';

const debugLog = (...args) => avatarContext.debugLog(...args);
const showToast = (...args) => avatarContext.showToast(...args);

// ==========================================
// 表情（[R] のメニューから切り替える）
// VRChat のアバターには表情ごとのシェイプキーがあるため、名前から表情の種類を推定する。
// VRM は Expression（happy など）をそのまま使う
// ==========================================
export const EXPRESSION_PRESETS = [
  { id: 'joy', label: '笑顔', vrm: 'happy', pattern: /笑|にこ|ニコ|smile|joy|happy|fun|egao/i },
  { id: 'angry', label: '怒り', vrm: 'angry', pattern: /怒|angry|ikari/i },
  { id: 'sad', label: '悲しみ', vrm: 'sad', pattern: /悲|困|泣|sad|sorrow|cry|komari/i },
  {
    id: 'mouthOpen',
    label: '口を開く',
    vrm: 'aa',
    pattern: /口[開あ]|開口|mouth.?open|jaw.?open|viseme.?aa|(^|[_\s.-])aa($|[_\s.-])|^あ$/i
  },
  { id: 'surprised', label: '驚き', vrm: 'surprised', pattern: /驚|びっくり|ビックリ|surprise|odoroki/i },
  { id: 'wink', label: 'ウィンク', vrm: 'blinkLeft', pattern: /ウィンク|ｳｨﾝｸ|wink/i, single: true },
  {
    id: 'blink',
    label: '目を閉じる',
    vrm: 'blink',
    pattern: /まばたき|瞬き|まぶた|瞼|目閉じ|閉じ目|blink|eyes?.*close|close.*eyes?/i
  },
  { id: 'jito', label: 'ジト目', vrm: 'relaxed', pattern: /じと|ジト|jito|半目/i }
];
const SIDED_MORPH = /([_.\s-](l|r|left|right)$)|左|右/i;
export let autoBlinkEnabled = true;
export function setAutoBlinkEnabled(value) {
  autoBlinkEnabled = Boolean(value);
}
const NEMESIS_NAME = /nemesis|ネメシス/i;
const NEMESIS_PRESET_NAMES = {
  joy: ['笑い', 'にこり'],
  angry: ['怒り'],
  sad: ['困る'],
  mouthOpen: ['口開き', '口開け', 'あ'],
  surprised: ['びっくり'],
  wink: ['ウィンク'],
  blink: ['まばたき'],
  jito: ['じと目']
};
export function isExpressionMorph(name) {
  return EXPRESSION_PRESETS.some((p) => p.pattern.test(name));
}

// 表情ごとの { mesh, index, base }（base は表情なしのときの重み）、VRM なら Expression 名
export let expressionTargets = new Map();
let expressionVrm = null;
let activeExpression = null;
const faceTrackingWeights = new Map();

export function collectExpressions(root, vrmInstance, fileName = '') {
  expressionTargets = new Map();
  faceTrackingWeights.clear();
  activeExpression = null;
  expressionVrm = vrmInstance;
  if (!root) return;
  if (vrmInstance && vrmInstance.expressionManager) {
    EXPRESSION_PRESETS.forEach((p) => {
      if (vrmInstance.expressionManager.getExpression(p.vrm)) expressionTargets.set(p.id, p.vrm);
    });
  } else {
    expressionTargets = collectMorphTargets(root, fileName);
  }
  debugLog(
    'expressions',
    Object.fromEntries(
      [...expressionTargets].map(([id, t]) => [
        id,
        typeof t === 'string'
          ? t
          : t.map(
              ({ mesh, index }) =>
                `${mesh.name}:${Object.keys(mesh.morphTargetDictionary).find((k) => mesh.morphTargetDictionary[k] === index)}`
            )
      ])
    )
  );
}

// このアバターで使える表情（メニューに並べる）
export function availableExpressions() {
  return EXPRESSION_PRESETS.filter((p) => expressionTargets.has(p.id)).map(({ id, label }) => ({ id, label }));
}
export function getActiveExpression() {
  return activeExpression;
}
// 同じ表情をもう一度選ぶと元に戻す
export function setExpression(id) {
  activeExpression = id === activeExpression ? null : id;
}

export function toggleAutoBlink() {
  autoBlinkEnabled = !autoBlinkEnabled;
  showToast(autoBlinkEnabled ? '自動まばたき: オン' : '自動まばたき: オフ');
  return autoBlinkEnabled;
}

export function setFaceTrackingWeights(weights) {
  faceTrackingWeights.clear();
  if (!weights) return;
  Object.entries(weights).forEach(([id, weight]) => {
    faceTrackingWeights.set(id, THREE.MathUtils.clamp(weight, 0, 1));
  });
}

// 表情を滑らかに切り替える（毎フレーム呼ぶ）
export function getLocalExpressionBindings() {
  return { targets: expressionTargets, vrm: expressionVrm };
}
export function getLocalExpressionInput() {
  return { expression: activeExpression, face: Object.fromEntries(faceTrackingWeights), blink: autoBlinkEnabled };
}

export function collectMorphTargets(root, fileName = '') {
  const targets = new Map();
  let isNemesis = NEMESIS_NAME.test(fileName);
  root.traverse((obj) => {
    isNemesis ||= NEMESIS_NAME.test(obj.name);
  });
  root.traverse((obj) => {
    if (!obj.isMesh || !obj.morphTargetDictionary || obj.userData.isBrowOverlay) return;
    const entries = Object.entries(obj.morphTargetDictionary);
    const nemesisEntries = isNemesis ? new Map(entries.map((entry) => [entry[0].split('|').at(-1), entry])) : null;
    EXPRESSION_PRESETS.forEach((p) => {
      let hits = entries.filter(([name]) => p.pattern.test(name));
      if (nemesisEntries) {
        // 完成済みの表情を使い、まぶた・口などの別バリエーションが同時に動くのを防ぐ
        const preset = NEMESIS_PRESET_NAMES[p.id].map((name) => nemesisEntries.get(name)).find(Boolean);
        if (preset) hits = [preset];
      }
      // 左右で分かれたものと両目用があれば両目用を使う。ウィンクは片目だけ使う
      const both = hits.filter(([name]) => !SIDED_MORPH.test(name));
      if (p.single) hits = hits.slice(0, 1);
      else if (both.length) hits = both;
      if (!hits.length) return;
      const list = targets.get(p.id) || [];
      hits.forEach(([, index]) => list.push({ mesh: obj, index, base: obj.morphTargetInfluences[index] }));
      targets.set(p.id, list);
    });
  });
  const explicit = new Map();
  root.traverse((mesh) => {
    if (!mesh.morphTargetInfluences || !Array.isArray(mesh.userData.sharedExpressions)) return;
    for (const b of mesh.userData.sharedExpressions) {
      if (
        !EXPRESSION_PRESETS.some((p) => p.id === b.id) ||
        !Number.isInteger(b.index) ||
        b.index < 0 ||
        b.index >= mesh.morphTargetInfluences.length
      )
        continue;
      const list = explicit.get(b.id) || [];
      list.push({
        mesh,
        index: b.index,
        base: Number.isFinite(b.base) ? b.base : 0,
        weight: Number.isFinite(b.weight) ? Math.max(0, Math.min(1, b.weight)) : 1
      });
      explicit.set(b.id, list);
    }
  });
  let authoritative = false;
  root.traverse((o) => {
    if (o.userData.sharedExpressionSchema === 1) authoritative = true;
  });
  if (authoritative) targets.clear();
  for (const [id, list] of explicit) targets.set(id, list);
  return targets;
}
export function getFaceTrackingState() {
  return Object.fromEntries(faceTrackingWeights);
}

export function getAutoBlinkEnabled() {
  return autoBlinkEnabled;
}
