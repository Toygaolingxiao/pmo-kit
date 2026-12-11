const DEFAULT_KEY = "pmo-kit-wbs-project-v4";

/**
 * プロジェクト保存先を UI から分離する薄いリポジトリです。
 * 読めた JSON はそのまま返す。開始日や案件コードでは消さない。
 * サンプルへ戻すときは、画面の確認つき操作から loadSeed を呼ぶ。
 */
export function createProjectRepository({ storageKey = DEFAULT_KEY, seedUrl = "/examples/development/project-plan.json" } = {}) {
  return {
    load() {
      const saved = localStorage.getItem(storageKey);
      if (!saved) return null;
      try {
        return JSON.parse(saved);
      } catch (error) {
        throw new Error(`保存済みプロジェクトを読み込めません: ${error.message}`);
      }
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
        throw error;
      }
    },
  };
}
