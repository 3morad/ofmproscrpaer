import path from "node:path";
import { extractAnalyticsFromPayloads } from "./network-extractors.js";
import { ensureDir, safeFilename, writeJson } from "../utils.js";

export async function fetchDirectAccountAnalytics(page, settings, account, { runDir, label, referenceDate = new Date() }) {
  if (!account.ofmId) {
    return emptyDirectResult("missing-ofm-id");
  }

  const rawDir = path.join(runDir, "raw", safeFilename(label), "direct-api");
  await ensureDir(rawDir);

  const endpointSpecs = [
    {
      key: "history",
      path: `/v2/user/creators/accounts/analytics-v3/history/${account.ofmId}`,
      pageSize: 200,
      paginated: true,
    },
    {
      key: "medias",
      path: `/v2/user/creators/accounts/medias/${account.ofmId}`,
      pageSize: 100,
      paginated: true,
    },
  ];

  const payloads = [];
  const requests = [];
  const errors = [];

  for (const spec of endpointSpecs) {
    try {
      const fetched = await fetchEndpointPages(page, settings, spec);
      for (const result of fetched) {
        const file = path.join(rawDir, `${spec.key}-page-${result.page}.json`);
        await writeJson(file, result.json);
        payloads.push({ record: { url: result.url, file, status: result.status }, json: result.json });
        requests.push({ key: spec.key, page: result.page, url: result.url, status: result.status, file });
      }
    } catch (error) {
      errors.push({ key: spec.key, error: error.message });
    }
  }

  const analytics = extractAnalyticsFromPayloads(payloads, account, referenceDate);
  return {
    ...analytics,
    requests,
    errors,
    source: "direct-api",
  };
}

async function fetchEndpointPages(page, settings, spec) {
  const first = await fetchJsonWithFallback(page, settings, spec.path, {
    page: 1,
    page_size: spec.pageSize,
  });
  const results = [{ ...first, page: 1 }];
  const pagination = first.json?.data?.pagination || first.json?.pagination || {};
  const totalPages = spec.paginated ? Number.parseInt(pagination.total_pages || "1", 10) : 1;
  const cappedPages = Number.isFinite(totalPages) ? Math.min(Math.max(totalPages, 1), 10) : 1;

  for (let pageNumber = 2; pageNumber <= cappedPages; pageNumber += 1) {
    results.push({
      ...(await fetchJsonWithFallback(page, settings, spec.path, {
        page: pageNumber,
        page_size: spec.pageSize,
      })),
      page: pageNumber,
    });
  }

  return results;
}

async function fetchJsonWithFallback(page, settings, pathName, params) {
  const apiBaseUrl = settings.ofm.apiBaseUrl || "https://api.ofmpro.com";
  const timeoutMs = settings.scrape.directApiRequestTimeoutMs || 10000;
  const candidates = [
    { url: absoluteApiUrl(apiBaseUrl, pathName, params), method: "POST" },
    { url: absoluteApiUrl(apiBaseUrl, pathName), method: "POST" },
    { url: absoluteApiUrl(apiBaseUrl, pathName, params), method: "GET" },
    { url: absoluteApiUrl(apiBaseUrl, pathName), method: "GET" },
  ];
  const failures = [];

  for (const candidate of candidates) {
    const result = await browserFetchJson(page, candidate.url, {
      method: candidate.method,
      timeoutMs,
    });
    if (result.ok) return result;
    failures.push(`${candidate.method} ${candidate.url} -> ${result.status} ${result.text?.slice(0, 120) || ""}`);
  }

  throw new Error(failures.join(" | "));
}

async function browserFetchJson(page, url, { method, timeoutMs }) {
  return page.evaluate(async ({ requestUrl, requestMethod, requestTimeoutMs }) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), requestTimeoutMs);
    let response;
    let text = "";

    try {
      response = await fetch(requestUrl, {
        method: requestMethod,
        body: requestMethod === "POST" ? "{}" : undefined,
        signal: controller.signal,
        mode: "cors",
        credentials: "include",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
      });
      text = await response.text();
    } catch (error) {
      clearTimeout(timer);
      return {
        ok: false,
        status: 0,
        url: requestUrl,
        json: null,
        text: error.name === "AbortError" ? `Timed out after ${requestTimeoutMs}ms` : error.message,
      };
    }

    clearTimeout(timer);
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    const apiError = Array.isArray(json?.error) ? json.error.map((item) => item?.message || item?.code).join(", ") : "";
    return {
      ok: response.ok && Boolean(json) && !apiError,
      status: response.status,
      url: response.url,
      json,
      text: apiError || text,
    };
  }, { requestUrl: url, requestMethod: method, requestTimeoutMs: timeoutMs });
}

function absoluteApiUrl(apiBaseUrl, pathName, params = {}) {
  const url = new URL(pathName, apiBaseUrl);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
  }
  return url.toString();
}

function emptyDirectResult(reason) {
  return {
    overview: {},
    history: [],
    topVideos: [],
    requests: [],
    errors: [{ key: "direct-api", error: reason }],
    source: "direct-api",
  };
}
