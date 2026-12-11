const STORE = "projects";
const VERSION = 1;
const PREFIX = "pmo-kit-project-store:";

export class ProjectStoreError extends Error {
  constructor(code, message, cause) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "ProjectStoreError";
    this.code = code;
  }
}

function invalid(message) {
  return new ProjectStoreError("invalid", message);
}

function requireId(value, label) {
  if (typeof value !== "string" || !value || value.trim() !== value) {
    throw invalid(`${label}を明示してください。前後に空白は使用できません。`);
  }
}

// JSON に変換すると失われる値を黙って保存しない。
function copyPlan(value) {
  const ancestors = new Set();
  function check(item) {
    if (item === null || typeof item === "string" || typeof item === "boolean") return;
    if (typeof item === "number" && Number.isFinite(item)) return;
    if (typeof item !== "object" || ancestors.has(item)) throw invalid("計画は循環のない JSON データで指定してください。");
    const array = Array.isArray(item);
    if (!array && Object.getPrototypeOf(item) !== Object.prototype && Object.getPrototypeOf(item) !== null) {
      throw invalid("計画は JSON オブジェクトで指定してください。");
    }
    ancestors.add(item);
    const keys = Reflect.ownKeys(item);
    if (array && (keys.length !== item.length + 1 || !keys.includes("length"))) {
      throw invalid("計画の配列に欠落や追加プロパティは使用できません。");
    }
    if (array) {
      for (let index = 0; index < item.length; index += 1) {
        if (!Object.hasOwn(item, index)) throw invalid("計画の配列に欠落は使用できません。");
      }
    }
    for (const key of keys) {
      if (array && key === "length") continue;
      const descriptor = Object.getOwnPropertyDescriptor(item, key);
      if (typeof key !== "string" || !descriptor.enumerable || !("value" in descriptor)) {
        throw invalid("計画には JSON のプロパティだけを指定してください。");
      }
      check(descriptor.value);
    }
    ancestors.delete(item);
  }
  if (!value || Array.isArray(value) || typeof value !== "object") throw invalid("計画は JSON オブジェクトで指定してください。");
  check(value);
  return JSON.parse(JSON.stringify(value));
}

function storageError(error) {
  if (error instanceof ProjectStoreError) return error;
  if (error?.name === "ConstraintError") {
    return new ProjectStoreError("exists", "同じプロジェクト ID は既に存在します。上書きしません。", error);
  }
  if (error?.name === "QuotaExceededError" || error?.name === "NS_ERROR_DOM_QUOTA_REACHED") {
    return new ProjectStoreError("quota", "保存容量を超えたため、プロジェクトを保存できません。", error);
  }
  return new ProjectStoreError("storage", "保存処理を完了できませんでした。", error);
}

/**
 * 名前空間ごとに独立したデータベースを明示的に開きます。
 * 既存画面や localStorage への接続、履歴、バックアップは提供しません。
 */
export function openProjectStoreIdb({ indexedDB, namespace } = {}) {
  try {
    if (!indexedDB || typeof indexedDB.open !== "function") throw invalid("IndexedDB を明示してください。");
    requireId(namespace, "名前空間");
  } catch (error) {
    return Promise.reject(error);
  }

  return new Promise((resolve, reject) => {
    let request;
    let settled = false;
    try {
      request = indexedDB.open(PREFIX + namespace, VERSION);
    } catch (error) {
      reject(storageError(error));
      return;
    }
    request.onupgradeneeded = () => {
      try {
        if (!request.result.objectStoreNames.contains(STORE)) {
          request.result.createObjectStore(STORE, { keyPath: "id" });
        }
      } catch (error) {
        try { request.transaction.abort(); } catch { /* 既に終了しています。 */ }
      }
    };
    request.onerror = () => {
      if (!settled) {
        settled = true;
        reject(storageError(request.error));
      }
    };
    request.onblocked = () => {
      if (!settled) {
        settled = true;
        reject(new ProjectStoreError("blocked", "データベースの更新が他の接続によりブロックされました。"));
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      if (settled) {
        db.close();
        return;
      }
      let closed = false;
      const pending = new Set();
      function close() {
        if (closed) return;
        closed = true;
        for (const tx of pending) {
          try { tx.abort(); } catch { /* 既に終了しています。 */ }
        }
        db.close();
      }
      db.onversionchange = close;
      db.onclose = close;
      try {
        const tx = db.transaction(STORE, "readonly");
        const store = tx.objectStore(STORE);
        if (store.keyPath !== "id" || store.autoIncrement) throw invalid("保存領域のキー設定が不正です。");
      } catch (error) {
        close();
        settled = true;
        reject(storageError(error));
        return;
      }

      function run(mode, start) {
        return new Promise((resolveOperation, rejectOperation) => {
          if (closed) {
            rejectOperation(new ProjectStoreError("closed", "データベース接続は閉じられています。"));
            return;
          }
          let tx;
          let result;
          let failure;
          try {
            tx = db.transaction(STORE, mode);
            pending.add(tx);
            tx.oncomplete = () => {
              pending.delete(tx);
              resolveOperation(result);
            };
            tx.onabort = () => {
              pending.delete(tx);
              rejectOperation(failure || storageError(tx.error));
            };
            tx.onerror = (event) => {
              failure = failure || storageError(event.target.error || tx.error);
            };
            const fail = (error) => {
              failure = storageError(error);
              try { tx.abort(); } catch { /* 既に終了しています。 */ }
            };
            start(tx.objectStore(STORE), (value) => { result = value; }, fail);
          } catch (error) {
            if (tx) {
              try { tx.abort(); } catch { /* 既に終了しています。 */ }
              pending.delete(tx);
            }
            rejectOperation(storageError(error));
          }
        });
      }

      settled = true;
      resolve({
        create(id, plan) {
          try {
            requireId(id, "プロジェクト ID");
            const record = { id, revision: 1, plan: copyPlan(plan) };
            return run("readwrite", (store, setResult) => {
              const add = store.add(record);
              add.onsuccess = () => setResult(record);
            });
          } catch (error) { return Promise.reject(error); }
        },
        get(id) {
          try {
            requireId(id, "プロジェクト ID");
            return run("readonly", (store, setResult) => {
              const get = store.get(id);
              get.onsuccess = () => setResult(get.result ?? null);
            });
          } catch (error) { return Promise.reject(error); }
        },
        list() {
          return run("readonly", (store, setResult) => {
            const get = store.getAll();
            get.onsuccess = () => setResult(get.result);
          });
        },
        update(id, expectedRevision, plan) {
          try {
            requireId(id, "プロジェクト ID");
            if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1 || expectedRevision >= Number.MAX_SAFE_INTEGER) {
              throw invalid("期待する修訂番号は正の安全な整数で指定してください。");
            }
            const copy = copyPlan(plan);
            return run("readwrite", (store, setResult, fail) => {
              const get = store.get(id);
              get.onsuccess = () => {
                try {
                  const current = get.result;
                  if (current === undefined) throw new ProjectStoreError("not-found", "プロジェクトが見つかりません。");
                  if (current.revision !== expectedRevision) throw new ProjectStoreError("conflict", "プロジェクトは別の操作で更新されました。再読み込みしてください。");
                  const next = { id, revision: expectedRevision + 1, plan: copy };
                  const put = store.put(next);
                  put.onsuccess = () => setResult(next);
                } catch (error) { fail(error); }
              };
            });
          } catch (error) { return Promise.reject(error); }
        },
        close,
      });
    };
  });
}
