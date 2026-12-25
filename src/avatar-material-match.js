// マテリアル名・テクスチャ名の照合（Unity の .mat とモデルのマテリアルを対応付ける）
// 法線・マスク・影・発光などベースカラー以外の画像（衣装テクスチャ候補から外す）
export const NON_ALBEDO_TEX_RE =
  /(normal|bump|_n\.|_nrm|mask|shadow|_sdw|emi(ss|t)|emission|matcap|outline|rim|spec|metal|rough|smooth|_ao[._]|occlusion|height|alpha|_msk)/i;
// 拡張子・色番号などを除いた比較用の語幹
export function texStem(name) {
  // 末尾が色名・番号のときだけ落とす
  const parts = name
    .toLowerCase()
    .replace(/\.[a-z0-9]+$/, '')
    .split(/[\s_\-.]+/)
    .filter(Boolean);
  const last = parts[parts.length - 1] || '';
  const isVariantSuffix =
    /^(\d+|v\d+|[a-z]\d*|black|white|red|blue|green|yellow|pink|purple|gray|grey|brown|orange|navy|beige|cyan|mint|gold|silver|黒|白|赤|青|緑|黄|桃|紫|灰|茶)$/.test(
      last
    );
  return (parts.length >= 2 && isVariantSuffix ? parts.slice(0, -1) : parts).join('_');
}
// 綴りの差を測る（材質名と .mat 名の表記ゆれ対策）
function editDistance(a, b) {
  const dp = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length];
}
// モデル側の材質名に対応する .mat を探す（完全一致 → 語順違い → 綴りの差2文字以内）
export function findMatInfo(map, name) {
  if (map.has(name)) return map.get(name);
  const sortedKey = (n) => nameTokens(n).sort().join('_');
  const key = sortedKey(name);
  let best = null;
  let bestD = 3;
  for (const [matName, info] of map) {
    if (key && sortedKey(matName) === key) return info;
    const d = editDistance(name, matName);
    if (d < bestD) {
      bestD = d;
      best = info;
    }
  }
  return best;
}
// 全 .mat に共通する接頭辞（アバター名など）を除いたうえで、5文字以上の共通部分が最も長い .mat を返す。
// 眉・目の材質は face / eye / brow を含む .mat を優先する
export function findMatInfoLoose(map, name) {
  const names = [...map.keys()];
  if (names.length === 0) return null;
  // .mat 名は大文字を含むことがあるため、小文字にそろえて比べる。返り値の name は元の表記のまま返す
  let prefix = names[0].toLowerCase();
  for (const n of names) {
    const lower = n.toLowerCase();
    while (prefix && !lower.startsWith(prefix)) prefix = prefix.slice(0, -1);
  }
  const strip = (n) => {
    const lower = n.toLowerCase();
    return (prefix && lower.startsWith(prefix) ? lower.slice(prefix.length) : lower).replace(/[^a-z0-9]/g, '');
  };
  const target = strip(name);
  const longestCommon = (a, b) => {
    let best = 0;
    for (let i = 0; i < a.length; i++) {
      for (let j = 0; j < b.length; j++) {
        let k = 0;
        while (a[i + k] && a[i + k] === b[j + k]) k++;
        if (k > best) best = k;
      }
    }
    return best;
  };
  const wantsFace = /(brow|eye|lash|mayu)/.test(target);
  let best = null;
  let bestScore = 4;
  for (const n of names) {
    let score = longestCommon(target, strip(n));
    if (score < 5) continue;
    if (wantsFace && /(face|eye|brow)/.test(n.toLowerCase())) score += 3;
    if (score > bestScore) {
      bestScore = score;
      best = { name: n, info: map.get(n) };
    }
  }
  return best;
}
export function nameTokens(name) {
  return name
    .toLowerCase()
    .replace(/\.[a-z0-9]+$/, '')
    .split(/[^a-z0-9\u3040-\u30ff\u4e00-\u9fff]+/)
    .filter((t) => t.length >= 2);
}
