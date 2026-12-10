// アバター関連のモジュールが共有する、scene.js から受け取るオブジェクト（debugLog・showToast など）。
// 各モジュールが scene.js を直接読み込むと循環参照になるため、initAvatarLoader でここに設定する
export const avatarContext = {
  debugLog: () => {},
  showToast: () => {}
};
