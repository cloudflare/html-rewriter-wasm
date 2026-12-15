// A service worker that rewrites with the global that the polyfill defines, for
// `browser.mjs`
import "/dist/universal/polyfill.browser.js";
import { runCases } from "/test/universal/run.mjs";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) =>
  event.waitUntil(self.clients.claim())
);

self.addEventListener("fetch", (event) => {
  const { pathname } = new URL(event.request.url);
  if (pathname === "/service-worker/cases") {
    event.respondWith(
      runCases(HTMLRewriter).then((results) => Response.json(results))
    );
  } else if (pathname === "/service-worker/page.html") {
    event.respondWith(
      fetch("/test/universal/page.html").then((response) =>
        new HTMLRewriter()
          .on("title", {
            element(element) {
              element.setInnerContent("rewritten by the service worker");
            },
          })
          .on("body", {
            element(element) {
              element.append(new Response("<p id=streamed>streamed</p>"), {
                html: true,
              });
            },
          })
          .transform(response)
      )
    );
  }
});
