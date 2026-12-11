import { checkBaselineProtection } from "./js/domain/baseline-protection.js";

function issueLines(result) {
  return result.issues.map((issue) => {
    const id = issue.id === null ? "ID 不明" : `ID「${issue.id}」`;
    const paths = issue.paths.length ? `（項目: ${issue.paths.join(", ")}）` : "";
    return `${id}: ${issue.reason}${paths}`;
  });
}

function protectionResult(existing, candidate) {
  if (!existing) return null;
  const result = checkBaselineProtection(existing, candidate);
  return result.allowed ? null : result;
}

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
    return {
      ...result,
      message: `基線を保護するため取り込みを中止しました。現在の計画は変更していません。\n\n${issueLines(result).join("\n")}`,
    };
  }
  return {
    ...result,
    message: result.addedIds.length ? "追加基線の回溯理由は確認していません。" : "",
  };
}

/**
 * 画面上の計画と保存済み計画の両方を守る。どちらかが無い場合はその側を比較しない。
 * 操作前に呼び、拒否なら計画を置き換えない。
 */
export function replacementRefusal({ current, stored, candidate, action }) {
  const details = [...new Set(
    [protectionResult(current, candidate), protectionResult(stored, candidate)]
      .filter(Boolean)
      .flatMap(issueLines),
  )];
  if (!details.length) return null;
  return `基線を保護するため${action}を中止しました。現在の計画は変更していません。\n\n${details.join("\n")}`;
}

/**
 * これから保存する計画が、保存済みの既存基線を変えるか消すかを見る。
 */
export function saveRefusal(stored, candidate) {
  const result = protectionResult(stored, candidate);
  if (!result) return null;
  return `基線を保護するため保存を中止しました。別の画面で保存された基線は上書きしていません。再読み込みして確認してください。\n\n${issueLines(result).join("\n")}`;
}
