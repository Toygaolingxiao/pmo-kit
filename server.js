import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const PORT = 4173;
const HOST = "127.0.0.1";

// 画面から直接または間接的に参照されるファイルだけを公開する。
const PUBLIC_FILES = new Set([
  "/web/index.html",
  "/web/styles.css",
  "/web/app.js",
  "/web/baseline-import.js",
  "/web/weekly-snapshot.js",
  "/web/report-snapshot-repository.js",
  "/web/report-snapshot-idb.js",
  "/web/repository.js",
  "/web/js/utils.js",
  "/web/js/holidays.js",
  "/web/js/gantt-calc.js",
  "/web/js/components/wbs-table.js",
  "/web/js/components/dialogs.js",
  "/web/js/components/meeting-adapter.js",
  "/web/js/components/history.js",
  "/web/js/components/tickets.js",
  "/web/js/components/master-board.js",
  "/web/js/domain/project-control.js",
  "/web/js/domain/project-plan.js",
  "/web/js/domain/traceable-control.js",
  "/web/js/domain/baseline-protection.js",
  "/web/js/domain/meeting-recurrence.js",
  "/web/js/domain/prepared-plan-json.js",
  "/web/js/domain/report-snapshot.js",
  "/web/js/ticket-fsm.js",
  "/web/js/masters.js",
  "/web/js/schedule.js",
  "/web/js/weekly.js",
  "/web/js/report-period.js",
  "/web/js/excel-io.js",
  "/web/js/wbs-operations.js",
  "/web/js/timeline-scale.js",
  "/node_modules/exceljs/dist/exceljs.min.js",
  "/examples/development/project-plan.json",
  "/examples/showcase/project-plan.json",
  "/VERSION",
]);

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};

function respond(res, status, message) {
  res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff" });
  res.end(message);
}

export function createServer({ root = rootDir } = {}) {
  const realRoot = fs.realpathSync(root);
  return http.createServer((req, res) => {
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.setHeader("Allow", "GET, HEAD");
      respond(res, 405, "許可されていないメソッドです");
      return;
    }

    let reqPath;
    try {
      reqPath = decodeURIComponent(req.url.split("?")[0]);
    } catch {
      respond(res, 400, "不正なリクエストです");
      return;
    }

    // デコード後に区切り文字と移動要素を検査し、正規化による迂回を防ぐ。
    if (!reqPath.startsWith("/") || reqPath.includes("\\") || reqPath.includes("\0") ||
        reqPath.split("/").some((part) => part === "." || part === "..")) {
      respond(res, 403, "アクセスできません");
      return;
    }
    if (reqPath === "/" || reqPath === "/web" || reqPath === "/web/") {
      reqPath = "/web/index.html";
    }
    if (!PUBLIC_FILES.has(reqPath)) {
      respond(res, 404, "ファイルが見つかりません");
      return;
    }

    const resolved = path.join(realRoot, ...reqPath.slice(1).split("/"));
    fs.realpath(resolved, (realErr, realPath) => {
      if (realErr) {
        respond(res, 404, "ファイルが見つかりません");
        return;
      }

      // リンク先がルート内でも非公開ファイルなら配信しない。
      const relative = path.relative(realRoot, realPath);
      const publicPath = `/${relative.split(path.sep).join("/")}`;
      if (!relative || path.isAbsolute(relative) || !PUBLIC_FILES.has(publicPath)) {
        respond(res, 404, "ファイルが見つかりません");
        return;
      }
      fs.stat(realPath, (err, stats) => {
        if (err || !stats.isFile()) {
          respond(res, 404, "ファイルが見つかりません");
          return;
        }

        const headers = {
          "Content-Type": MIME_TYPES[path.extname(realPath).toLowerCase()] || "application/octet-stream",
          "Cache-Control": "no-cache",
          "X-Content-Type-Options": "nosniff",
        };
        if (req.method === "HEAD") {
          res.writeHead(200, headers);
          res.end();
          return;
        }
        const stream = fs.createReadStream(realPath);
        stream.on("open", () => {
          res.writeHead(200, headers);
          stream.pipe(res);
        });
        stream.on("error", () => {
          if (!res.headersSent) {
            respond(res, 404, "ファイルが見つかりません");
          } else {
            res.destroy();
          }
        });
      });
    });
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  createServer().listen(PORT, HOST, () => {
    console.log(`PMO-kit ワークベンチ: http://${HOST}:${PORT}/web/`);
  });
}
