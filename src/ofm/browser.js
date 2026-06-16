import path from "node:path";
import { createRequire } from "node:module";
import { exists, ensureDir } from "../utils.js";

const bundledPlaywrightNodeModules =
  "C:\\Users\\MSI\\.cache\\codex-runtimes\\codex-primary-runtime\\dependencies\\node\\node_modules\\.pnpm\\playwright@1.60.0\\node_modules";

export async function loadPlaywright() {
  try {
    return await import("playwright");
  } catch (error) {
    const candidates = [process.env.PLAYWRIGHT_NODE_MODULES, bundledPlaywrightNodeModules].filter(Boolean);

    for (const nodeModulesDir of candidates) {
      const packageJson = path.join(nodeModulesDir, "playwright", "package.json");
      if (await exists(packageJson)) {
        const require = createRequire(packageJson);
        return require("playwright");
      }
    }

    throw new Error(
      `Playwright is not available. Run npm install, or set PLAYWRIGHT_NODE_MODULES to a node_modules folder containing playwright. Original error: ${error.message}`,
    );
  }
}

export async function openPersistentContext(settings, options = {}) {
  const { chromium } = await loadPlaywright();
  const userDataDir = settings.paths.storageDir;
  await ensureDir(userDataDir);

  const context = await chromium.launchPersistentContext(userDataDir, {
    headless: options.headless ?? settings.ofm.headless,
    acceptDownloads: true,
    viewport: { width: 1440, height: 1000 },
    downloadsPath: path.join(userDataDir, "downloads"),
  });

  context.setDefaultTimeout(settings.ofm.navigationTimeoutMs);
  context.setDefaultNavigationTimeout(settings.ofm.navigationTimeoutMs);
  return context;
}

export async function firstPage(context) {
  const pages = context.pages();
  return pages[0] || context.newPage();
}

export function absoluteOfmUrl(settings, urlOrPath = "/") {
  if (/^https?:\/\//i.test(urlOrPath)) return urlOrPath;
  return new URL(urlOrPath, settings.ofm.baseUrl).toString();
}

export async function gotoOfm(page, settings, urlOrPath = "/", options = {}) {
  const url = absoluteOfmUrl(settings, urlOrPath);
  await page.goto(url, { waitUntil: "domcontentloaded" });
  if (options.waitForNetworkIdle !== false) {
    await page.waitForLoadState("networkidle", { timeout: settings.ofm.navigationTimeoutMs }).catch(() => {});
  }
  return url;
}
