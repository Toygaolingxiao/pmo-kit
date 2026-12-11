const STORE = "snapshots";
const VERSION = 1;

/**
 * 明示されたデータベースだけを開きます。既存の画面や保存先には接続しません。
 * indexedDB はブラウザーの IDBFactory、databaseName は専用の保存先名です。
 * バージョン 1 に id を主キーとする snapshots 領域を作成します。
 * versionchange を受けた接続は保留中の操作を中止して閉じます。
 * これはレポート保存用の部品であり、履歴全体やバックアップではありません。
 * 不要になったら close() を呼び出してください。
 */
export function openReportSnapshotIdb({ indexedDB, databaseName } = {}) {
  if (!indexedDB || typeof indexedDB.open !== "function"
    || typeof databaseName !== "string" || !databaseName.trim() || databaseName !== databaseName.trim()) {
    return Promise.reject(new Error("IndexedDB とデータベース名を明示してください。"));
  }

  return new Promise((resolve, reject) => {
    let request;
    let settled = false;
    try {
      request = indexedDB.open(databaseName, VERSION);
    } catch (error) {
      reject(error);
      return;
    }

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "id" });
    };
    request.onerror = () => {
      if (!settled) {
        settled = true;
        reject(request.error || new Error("データベースを開けません。"));
      }
    };
    request.onblocked = () => {
      if (!settled) {
        settled = true;
        reject(new Error("データベースの更新が他の接続によりブロックされました。"));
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
      const close = () => {
        if (closed) return;
        closed = true;
        for (const transaction of pending) {
          try { transaction.abort(); } catch { /* 完了済みのトランザクション */ }
        }
        db.close();
      };
      db.onversionchange = close;
      db.onclose = close;

      try {
        const transaction = db.transaction(STORE, "readonly");
        const store = transaction.objectStore(STORE);
        if (store.keyPath !== "id" || store.autoIncrement) {
          close();
          settled = true;
          reject(new Error("保存領域のキー設定が不正です。"));
          return;
        }
      } catch (error) {
        close();
        settled = true;
        reject(error);
        return;
      }

      function run(mode, start) {
        return new Promise((resolveOperation, rejectOperation) => {
          if (closed) {
            rejectOperation(new Error("データベース接続は閉じられています。"));
            return;
          }
          let transaction;
          let result;
          let failure;
          try {
            transaction = db.transaction(STORE, mode);
            pending.add(transaction);
            transaction.oncomplete = () => {
              pending.delete(transaction);
              if (closed) rejectOperation(new Error("データベース接続が閉じられました。"));
              else if (failure) rejectOperation(failure);
              else resolveOperation(result);
            };
            transaction.onabort = () => {
              pending.delete(transaction);
              rejectOperation(failure || transaction.error || new Error("トランザクションが中止されました。"));
            };
            transaction.onerror = (event) => {
              failure = failure || event.target.error || transaction.error;
            };
            start(transaction.objectStore(STORE), (value) => { result = value; }, (error) => { failure = error; });
          } catch (error) {
            if (transaction) {
              pending.delete(transaction);
              try { transaction.abort(); } catch { /* 既に終了しています */ }
            }
            rejectOperation(error);
          }
        });
      }

      settled = true;
      resolve({
        append(record) {
          return run("readwrite", (store, setResult) => {
            const add = store.add(record);
            add.onsuccess = () => setResult({ status: "inserted" });
            add.onerror = (event) => {
              if (add.error?.name === "ConstraintError") {
                event.preventDefault();
                event.stopPropagation();
                setResult({ status: "exists" });
              }
            };
          });
        },
        get(id) {
          return run("readonly", (store, setResult) => {
            const request = store.get(id);
            request.onsuccess = () => setResult(request.result === undefined ? null : request.result);
          });
        },
        list() {
          return run("readonly", (store, setResult) => {
            const keys = store.getAllKeys();
            const records = store.getAll();
            records.onsuccess = () => setResult(records.result.map((record, index) => ({ key: keys.result[index], record })));
          });
        },
        close,
      });
    };
  });
}
