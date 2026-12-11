const MAX_SNAPSHOT_BYTES = 5 * 1024 * 1024;
const MAX_ID_LENGTH = 256;

/**
 * レポートの永続化境界。自動的にデータベースを開いたり既存の保存先へ接続したりしません。
 *
 * adapter は append(record), get(id), list() を持つ非同期実装を指定します。
 * append は一意キー id の原子的な追加を行い、コミット後にのみ
 * {status: "inserted"} または {status: "exists"} を返してください。
 * get はレコードまたは null、list は {key, record} の配列を返してください。
 * key は保存先の実際の主キーで、record.id から作り直さないでください。
 * 例外時に書き込み結果が不明な場合があるため、呼び出し側で再確認が必要です。
 * IndexedDB の実装では add とトランザクション完了を使い、後から既存値を変更しないでください。
 *
 * verifyReportSnapshot には領域コアの同名関数を渡してください。
 * JSON は元のスナップショット形式で、レポートの Base64 と入力計画を含めて
 * UTF-8 で 5 MiB までです。バックアップへ渡す場合は検証済み snapshot を data に使えます。
 * 参照 ID の一致は検証しますが、プロジェクトやベースラインの存在は保証しません。
 * SHA-256 は偶発的な破損の検出用であり、認証や改ざん防止ではありません。
 */
export function createReportSnapshotRepository({ adapter, verifyReportSnapshot } = {}) {
  if (!adapter || ["append", "get", "list"].some((key) => typeof adapter[key] !== "function")) {
    throw new Error("トランザクション対応の保存アダプターを指定してください。自動的な保存先への切り替えは行いません。");
  }
  if (typeof verifyReportSnapshot !== "function") {
    throw new Error("レポートスナップショットの検証関数を指定してください。");
  }

  function id(value, label) {
    if (typeof value !== "string" || value.length === 0 || value.length > MAX_ID_LENGTH || value !== value.trim()) {
      throw new Error(`${label}は前後に空白のない ${MAX_ID_LENGTH} 文字以内の文字列で指定してください。`);
    }
    return value;
  }

  function storageError(action, error, uncertain = false) {
    const quota = error?.name === "QuotaExceededError" || error?.name === "NS_ERROR_DOM_QUOTA_REACHED";
    const detail = quota ? "保存容量を確認してください。" : "ブラウザの保存設定を確認してください。";
    return new Error(`レポートスナップショットを${action}できません。${detail}${uncertain ? "保存結果が不明なため、同じ ID を読み直して確認してください。" : ""}`, { cause: error });
  }

  async function checkRecord(record, expectedId) {
    if (!record || typeof record !== "object" || Array.isArray(record)
      || Object.keys(record).sort().join(",") !== "id,projectId,snapshotJson"
      || typeof record.snapshotJson !== "string") {
      throw new Error("保存レコードの形式が不正です。");
    }
    id(record.id, "スナップショット ID");
    id(record.projectId, "プロジェクト ID");
    if (expectedId !== undefined && record.id !== expectedId) throw new Error("保存レコードの ID が一致しません。");
    if (record.snapshotJson.length > MAX_SNAPSHOT_BYTES
      || new TextEncoder().encode(record.snapshotJson).length > MAX_SNAPSHOT_BYTES) {
      throw new Error("保存レコードのサイズが上限を超えています。");
    }
    let value;
    try {
      value = JSON.parse(record.snapshotJson);
    } catch (error) {
      throw new Error("保存された JSON が破損しています。", { cause: error });
    }
    let snapshot;
    try {
      snapshot = await verifyReportSnapshot(value);
    } catch (error) {
      throw new Error("保存されたスナップショットを検証できません。", { cause: error });
    }
    if (!snapshot || snapshot.project?.id !== record.projectId) {
      throw new Error("保存レコードとスナップショットのプロジェクト ID が一致しません。");
    }
    return { id: record.id, projectId: record.projectId, snapshot };
  }

  return {
    /**
     * 呼び出し側が安定 ID と参照先 ID を指定します。
     * 読み戻しに失敗しても削除せず、結果不明として再確認を促します。
     */
    async append({ id: snapshotId, projectId, snapshot } = {}) {
      id(snapshotId, "スナップショット ID");
      id(projectId, "プロジェクト ID");
      let verified;
      try {
        verified = await verifyReportSnapshot(snapshot);
      } catch (error) {
        throw new Error("保存前のスナップショットを検証できません。", { cause: error });
      }
      if (!verified || verified.project?.id !== projectId) {
        throw new Error("指定されたプロジェクト ID がスナップショットと一致しません。");
      }
      let snapshotJson;
      try {
        snapshotJson = JSON.stringify(verified);
      } catch (error) {
        throw new Error("スナップショットを JSON に変換できません。", { cause: error });
      }
      if (typeof snapshotJson !== "string") throw new Error("スナップショットを JSON に変換できません。");
      if (snapshotJson.length > MAX_SNAPSHOT_BYTES || new TextEncoder().encode(snapshotJson).length > MAX_SNAPSHOT_BYTES) {
        throw new Error("スナップショットの JSON サイズが上限の 5 MiB を超えています。");
      }
      const record = { id: snapshotId, projectId, snapshotJson };
      await checkRecord(record, snapshotId);
      let result;
      try {
        result = await adapter.append({ ...record });
      } catch (error) {
        throw storageError("保存", error, true);
      }
      if (result?.status === "exists") throw new Error("同じスナップショット ID が既に存在します。上書きしません。");
      if (result?.status !== "inserted") {
        throw new Error("保存の完了を確認できません。同じ ID を読み直して確認してください。");
      }
      let stored;
      try {
        stored = await adapter.get(snapshotId);
      } catch (error) {
        throw storageError("読み戻し", error, true);
      }
      try {
        if (!stored || stored.snapshotJson !== snapshotJson) throw new Error("保存前後の JSON が一致しません。");
        return await checkRecord(stored, snapshotId);
      } catch (error) {
        throw new Error("保存後の読み戻しを確認できません。保存済みの可能性があるため、同じ ID を確認してください。", { cause: error });
      }
    },

    async get(snapshotId) {
      id(snapshotId, "スナップショット ID");
      let record;
      try {
        record = await adapter.get(snapshotId);
      } catch (error) {
        throw storageError("読み込み", error);
      }
      if (record === null) return null;
      try {
        return await checkRecord(record, snapshotId);
      } catch (error) {
        throw new Error(`スナップショット ID「${snapshotId}」の保存データが破損しているか検証できません。${error.message}`, { cause: error });
      }
    },

    /** 不正な各レコードを一覧から除外せず、個別のエラーとして返します。 */
    async list() {
      let records;
      try {
        records = await adapter.list();
      } catch (error) {
        throw storageError("一覧取得", error);
      }
      if (!Array.isArray(records)) throw new Error("スナップショット一覧の取得結果が不正です。");
      const seen = new Set();
      const results = [];
      for (const entry of records) {
        try {
          if (!entry || typeof entry !== "object" || Array.isArray(entry)
            || Object.keys(entry).sort().join(",") !== "key,record") {
            throw new Error("一覧レコードの形式が不正です。");
          }
          id(entry.key, "保存先のキー");
          const item = await checkRecord(entry.record, entry.key);
          if (seen.has(item.id)) throw new Error("同じスナップショット ID が重複しています。");
          seen.add(item.id);
          results.push({ ok: true, ...item });
        } catch (error) {
          results.push({ ok: false, id: typeof entry?.key === "string" ? entry.key : null, error });
        }
      }
      return results;
    },
  };
}
