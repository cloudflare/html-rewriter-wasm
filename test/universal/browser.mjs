// Runs the cases with the universal HTMLRewriter in browsers, in a page and in a service
// worker: `npm run test:browser`. The browsers come from Playwright:
// `npx playwright install chromium firefox webkit`.
// To run some of them only: `npm run test:browser -- chromium`
import assert from "node:assert";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as playwright from "playwright";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../.."
);
const expected = JSON.parse(
  await readFile(path.join(root, "test/universal/expected.json"), "utf8")
);

const contentTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".wasm": "application/wasm",
};

// Serves `dist` and `test/universal` of this package
const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url, "http://localhost");
  const file = path.join(root, pathname);
  const served = ["dist", "test/universal"].some((dir) =>
    file.startsWith(path.join(root, dir) + path.sep)
  );
  try {
    if (!served) throw new Error("not served");
    const content = await readFile(file);
    res.writeHead(200, {
      "content-type":
        contentTypes[path.extname(file)] ?? "application/octet-stream",
      // Lets the service worker control every page of this server
      "service-worker-allowed": "/",
    });
    res.end(content);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

const names = process.argv.slice(2);
if (names.length === 0) names.push("chromium", "firefox", "webkit");

let failed = false;
async function check(name, fn) {
  try {
    await fn();
    console.log(`  ✔ ${name}`);
  } catch (e) {
    failed = true;
    console.log(`  ✖ ${name}\n${e?.stack ?? e}`);
  }
}

for (const name of names) {
  console.log(name);
  const browser = await playwright[name].launch();
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    page.on("pageerror", (e) => console.log(`  page error: ${e}`));
    await page.goto(`${origin}/test/universal/page.html`);

    await check(
      "an invalid selector fails the body while the module is loading",
      async () => {
        const result = await page.evaluate(async () => {
          const { HTMLRewriter } = await import("/dist/universal/browser.js");
          const rewriter = new HTMLRewriter().on("p:::", {});
          try {
            await rewriter
              .transform(new Response("<p></p>"))
              .body.getReader()
              .read();
          } catch (e) {
            return [e.constructor.name, e.message];
          }
        });
        assert.deepStrictEqual(result, [
          "TypeError",
          "Parser error: Unsupported pseudo-class or pseudo-element in selector.",
        ]);
      }
    );

    await check("behaves like workerd in a page", async () => {
      const results = await page.evaluate(async () => {
        const { HTMLRewriter } = await import("/dist/universal/browser.js");
        const { runCases } = await import("/test/universal/run.mjs");
        return await runCases(HTMLRewriter);
      });
      assert.deepStrictEqual(results, expected);
    });

    await check(
      "the polyfill defines the global, and the module is fetched once",
      async () => {
        const result = await page.evaluate(async () => {
          const { HTMLRewriter } = await import("/dist/universal/browser.js");
          const before = typeof globalThis.HTMLRewriter;
          const polyfill = await import("/dist/universal/polyfill.browser.js");
          return {
            before,
            exports: Object.keys(polyfill),
            global: globalThis.HTMLRewriter === HTMLRewriter,
            fetches: performance
              .getEntriesByType("resource")
              .filter((entry) => entry.name.endsWith(".wasm")).length,
          };
        });
        assert.deepStrictEqual(result, {
          before: "undefined",
          exports: [],
          global: true,
          fetches: 1,
        });
      }
    );

    await check("behaves like workerd in a service worker", async () => {
      const results = await page.evaluate(async () => {
        await navigator.serviceWorker.register(
          "/test/universal/service_worker.js",
          { type: "module", scope: "/" }
        );
        await navigator.serviceWorker.ready;
        if (!navigator.serviceWorker.controller) {
          await new Promise((resolve) =>
            navigator.serviceWorker.addEventListener(
              "controllerchange",
              resolve,
              { once: true }
            )
          );
        }
        return await (await fetch("/service-worker/cases")).json();
      });
      assert.deepStrictEqual(results, expected);
    });

    await check(
      "a service worker rewrites a page while it streams",
      async () => {
        await page.goto(`${origin}/service-worker/page.html`);
        assert.strictEqual(
          await page.title(),
          "rewritten by the service worker"
        );
        assert.strictEqual(await page.textContent("#streamed"), "streamed");
      }
    );
  } finally {
    await browser.close();
  }
}

server.close();
if (failed) process.exitCode = 1;
