import path from "node:path";
import { ensureDir, safeFilename } from "../utils.js";
import fs from "node:fs/promises";

export function attachNetworkCapture(page, { runDir, label, settings }) {
  const records = [];
  const pending = new Set();
  let counter = 0;
  const rawDir = path.join(runDir, "raw", safeFilename(label));

  const listener = (response) => {
    const promise = captureResponse(response, {
      rawDir,
      settings,
      index: counter += 1,
    })
      .then((record) => {
        if (record) records.push(record);
      })
      .catch((error) => {
        records.push({
          capturedAt: new Date().toISOString(),
          url: response.url(),
          status: response.status(),
          error: error.message,
        });
      })
      .finally(() => pending.delete(promise));

    pending.add(promise);
  };

  page.on("response", listener);

  return {
    records,
    async stop() {
      page.off("response", listener);
      await Promise.allSettled([...pending]);
      return records;
    },
  };
}

async function captureResponse(response, { rawDir, settings, index }) {
  const request = response.request();
  const resourceType = request.resourceType();
  if (!["fetch", "xhr", "document"].includes(resourceType)) return null;

  const url = response.url();
  if (!shouldCaptureUrl(url, settings.ofm.requestCapture.urlAllowlist)) return null;

  const headers = response.headers();
  const contentType = headers["content-type"] || "";
  if (!/json|text|javascript/i.test(contentType)) return null;

  let text = await response.text();
  const truncated = text.length > settings.ofm.requestCapture.maxBodyBytes;
  if (truncated) {
    text = text.slice(0, settings.ofm.requestCapture.maxBodyBytes);
  }

  await ensureDir(rawDir);
  const extension = /json/i.test(contentType) || looksLikeJson(text) ? "json" : "txt";
  const fileName = `${String(index).padStart(4, "0")}-${safeFilename(new URL(url).pathname)}.${extension}`;
  const filePath = path.join(rawDir, fileName);
  await fs.writeFile(filePath, text, "utf8");

  return {
    capturedAt: new Date().toISOString(),
    url,
    method: request.method(),
    resourceType,
    status: response.status(),
    contentType,
    truncated,
    file: filePath,
  };
}

function shouldCaptureUrl(url, allowlist) {
  const normalized = url.toLowerCase();
  return allowlist.some((term) => normalized.includes(String(term).toLowerCase()));
}

function looksLikeJson(text) {
  const trimmed = text.trim();
  return trimmed.startsWith("{") || trimmed.startsWith("[");
}
