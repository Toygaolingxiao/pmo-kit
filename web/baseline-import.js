import { checkBaselineProtection } from "./js/domain/baseline-protection.js";

/**
 * 検証・正規化済みの計画を適用直前に比較する。表示や保存は呼出元が行う。
 */
export function assessBaselineImport(existing, candidate) {
  if (!existing) {
    return {
      allowed: false,
      addedIds: [],
      issues: [],
      message: "計画の読み込みが完了していません。再度お試しください。",
    };
  }
  const result = checkBaselineProtection(existing, candidate);
  if (!result.allowed) {
    const details = result.issues.map((issue) => {
      const id = issue.id === null ? "ID 不明" : `ID「${issue.id}」`;
      const paths = issue.paths.length ? `（項目: ${issue.paths.join(", ")}）` : "";
      return `${id}: ${issue.reason}${paths}`;
    });
    return {
      ...result,
      message: `基線を保護するため取り込みを中止しました。現在の計画は変更していません。\n\n${details.join("\n")}`,
    };
  }
  return {
    ...result,
    message: result.addedIds.length ? "追加基線の回溯理由は確認していません。" : "",
  };
}
