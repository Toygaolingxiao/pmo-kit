const DEFAULT_KEY = "pmo-kit-wbs-project-v4";
const LEGACY_KEY = "pmo-kit-wbs-draft";

/**
 * プロジェクト保存先を UI から分離する薄いリポジトリです。
 * 読めた JSON はそのまま返す。開始日や案件コードでは消さない。
 * サンプルへ戻すときは、画面の確認つき操作から loadSeed を呼ぶ。
 */
export function createProjectRepository({ storageKey = DEFAULT_KEY, seedUrl = "/examples/development/project-plan.json" } = {}) {
  function read(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      throw new Error("ブラウザの保存データを読み込めません。保存設定を確認してください。");
    }
  }

  return {
    load() {
      const saved = read(storageKey);
      if (saved !== null) return { key: storageKey, raw: saved, legacy: false };
      const legacy = read(LEGACY_KEY);
      return legacy === null ? null : { key: LEGACY_KEY, raw: legacy, legacy: true };
    },
    replace(snapshot, plan) {
      if (read(snapshot.key) !== snapshot.raw ||
          (snapshot.key !== storageKey && read(storageKey) !== null)) {
        throw new Error("保存済みデータが別の画面で変更されました。再読み込みして確認してください。");
      }

      // 既存の退避を上書きせず、書き込み後に元の文字列を検証する。
      let suffix = 1;
      let backupKey = `${snapshot.key}.backup.${suffix}`;
      while (read(backupKey) !== null) {
        backupKey = `${snapshot.key}.backup.${++suffix}`;
      }
      try {
        localStorage.setItem(backupKey, snapshot.raw);
      } catch {
        throw new Error("元データをバックアップできません。ブラウザの保存設定と空き容量を確認してください。");
      }
      if (read(backupKey) !== snapshot.raw) {
        throw new Error("元データのバックアップを確認できませんでした。");
      }
      if (read(snapshot.key) !== snapshot.raw ||
          (snapshot.key !== storageKey && read(storageKey) !== null)) {
        throw new Error("保存済みデータが別の画面で変更されました。再読み込みして確認してください。");
      }
      this.save(plan);
    },
    async loadSeed() {
      const response = await fetch(seedUrl);
      if (!response.ok) throw new Error("プロジェクト計画を読み込めません。");
      return response.json();
    },
    save(plan) {
      try {
        localStorage.setItem(storageKey, JSON.stringify(plan));
      } catch (error) {
        const quota = error?.name === "QuotaExceededError" || error?.name === "NS_ERROR_DOM_QUOTA_REACHED" || error?.code === 22;
        if (quota) {
          throw new Error("ブラウザの保存容量を超えました。計画データを書き出してから、不要な履歴を減らしてください。");
        }
        throw new Error("ブラウザに計画を保存できません。保存設定を確認してください。");
      }
    },
  };
}
