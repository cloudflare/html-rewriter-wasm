import { HTMLRewriter as BaseHTMLRewriter } from "./html_rewriter.js";

// Selectors that are known to be valid, so that each is only parsed once
const validSelectors = new Set();
const MAX_VALID_SELECTORS = 1000;

/**
 * @param {string} selector
 * @throws {TypeError} if the selector is invalid or unsupported
 */
function validateSelector(selector) {
  if (validSelectors.has(selector)) return;
  const rewriter = new BaseHTMLRewriter(() => {});
  try {
    rewriter.on(selector, {});
  } finally {
    rewriter.free();
  }
  if (validSelectors.size < MAX_VALID_SELECTORS) validSelectors.add(selector);
}

/**
 * @param {unknown} handlers
 * @param {string} method
 */
function validateHandlers(handlers, method) {
  if (handlers == null) return;
  if (typeof handlers !== "object" && typeof handlers !== "function") {
    throw new TypeError(
      `Failed to execute '${method}' on 'HTMLRewriter': the handlers must be an object.`
    );
  }
}

/**
 * @param {unknown} value
 * @returns {value is Response}
 */
function isResponse(value) {
  return (
    value instanceof Response ||
    // A response from another realm
    Object.prototype.toString.call(value) === "[object Response]"
  );
}

/**
 * Creates an `HTMLRewriter` class with the API of the one that's built into
 * Cloudflare Workers, on top of the WebAssembly module.
 *
 * How the module is loaded depends on the runtime. Pass `initSync` where it can
 * be loaded synchronously, and `init` where it can't. Either is called
 * repeatedly, and must do nothing once the module is loaded.
 *
 * @param {{initSync: () => void} | {init: () => Promise<unknown>}} loader
 */
export function createHTMLRewriter(loader) {
  let loaded = false;

  /**
   * Starts loading the module, without waiting for it and without reporting a
   * failure: `transform()` tries again, and reports it.
   */
  function preload() {
    if (loaded) return;
    if (loader.initSync) {
      loader.initSync();
      loaded = true;
    } else {
      load().catch(() => {});
    }
  }

  async function load() {
    if (loaded) return;
    await loader.init();
    loaded = true;
  }

  return class HTMLRewriter {
    /** @type {[selector: string, handlers: object][]} */
    #elementHandlers = [];
    /** @type {object[]} */
    #documentHandlers = [];

    constructor() {
      preload();
    }

    /**
     * @param {string} selector
     * @param {object} handlers
     */
    on(selector, handlers) {
      selector = String(selector);
      validateHandlers(handlers, "on");
      // Where the module is loaded asynchronously and isn't there yet, an
      // invalid selector fails the body of the transformed response instead
      if (loaded) validateSelector(selector);
      this.#elementHandlers.push([selector, handlers ?? {}]);
      return this;
    }

    /**
     * @param {object} handlers
     */
    onDocument(handlers) {
      validateHandlers(handlers, "onDocument");
      this.#documentHandlers.push(handlers ?? {});
      return this;
    }

    /**
     * @param {Response} response
     * @returns {Response}
     */
    transform(response) {
      if (!isResponse(response)) {
        throw new TypeError(
          "Failed to execute 'transform' on 'HTMLRewriter': parameter 1 is not of type 'Response'."
        );
      }
      const body = response.body;
      // There's nothing to rewrite, and no handler is called, the one for the
      // end of the document included
      if (body === null) return response;
      if (response.bodyUsed) {
        throw new TypeError(
          "Failed to execute 'transform' on 'HTMLRewriter': the body of the response was already used."
        );
      }

      // Handlers registered from now on don't apply to this response
      const elementHandlers = [...this.#elementHandlers];
      const documentHandlers = [...this.#documentHandlers];

      const reader = body.getReader();
      /** @type {ReadableStreamDefaultController} */
      let controller;
      /** @type {BaseHTMLRewriter | undefined} */
      let rewriter;
      let started = false;
      let cancelled = false;
      /** @type {unknown} */
      let cancelReason;
      // Whether the consumer of the body is waiting for a chunk
      let wanted = false;
      /** @type {{promise: Promise<void>, resolve: () => void, reject: (reason: unknown) => void} | undefined} */
      let demand;

      /**
       * Returns nothing if the consumer of the body is waiting for a chunk,
       * and a promise for when it is otherwise. That promise is rejected if
       * the body is cancelled. Nobody has to handle the rejection.
       * @returns {Promise<void> | undefined}
       */
      const untilWanted = () => {
        if (cancelled) {
          const rejected = Promise.reject(cancelReason);
          rejected.catch(() => {});
          return rejected;
        }
        if (wanted) return;
        if (demand === undefined) {
          demand = Promise.withResolvers
            ? Promise.withResolvers()
            : (() => {
                let resolve, reject;
                const promise = new Promise((res, rej) => {
                  resolve = res;
                  reject = rej;
                });
                return { promise, resolve, reject };
              })();
          demand.promise.catch(() => {});
        }
        return demand.promise;
      };

      /**
       * Receives the output of the rewriter. The promise it returns holds up
       * content that the rewriter reads from a stream, and nothing else: the
       * output for one chunk of the source can't be held up.
       * @param {Uint8Array} chunk
       */
      const outputSink = (chunk) => {
        if (chunk.length === 0) return;
        // This is called from WebAssembly, which an exception would abort.
        // Enqueuing throws once the body was cancelled.
        try {
          controller.enqueue(chunk);
          wanted = false;
        } catch {}
        return untilWanted();
      };

      /**
       * Calls `fn` with the rewriter, which is created when there is
       * something to rewrite, so that a response that is never read doesn't
       * hold on to one.
       * @param {(rewriter: BaseHTMLRewriter) => Promise<unknown>} fn
       */
      const run = async (fn) => {
        if (rewriter === undefined) {
          await load();
          const created = new BaseHTMLRewriter(outputSink);
          try {
            for (const [selector, handlers] of elementHandlers) {
              created.on(selector, handlers);
            }
            for (const handlers of documentHandlers) {
              created.onDocument(handlers);
            }
          } catch (e) {
            created.free();
            throw e;
          }
          rewriter = created;
        }
        await fn(rewriter);
      };

      /**
       * Writes the source to the rewriter, a chunk whenever the consumer of
       * the body waits for one. The outcome is reported through the body.
       */
      const pump = async () => {
        try {
          while (true) {
            await untilWanted();
            const { done, value } = await reader.read();
            if (done) {
              await run((rewriter) => rewriter.end());
              controller.close();
              return;
            }
            await run((rewriter) => rewriter.write(value));
          }
        } catch (e) {
          if (!cancelled) {
            controller.error(e);
            reader.cancel(e).catch(() => {});
          }
        } finally {
          // No handler is running anymore, so the rewriter can be freed
          rewriter?.free();
        }
      };

      const readable = new ReadableStream(
        {
          start(c) {
            controller = c;
          },
          // Not async: the next call must not wait for the rewriter, which
          // may be waiting for that call
          pull() {
            wanted = true;
            demand?.resolve();
            demand = undefined;
            if (!started) {
              started = true;
              pump();
            }
          },
          cancel(reason) {
            cancelled = true;
            cancelReason = reason;
            demand?.reject(reason);
            demand = undefined;
            // A handler may still be running. The rewriter fails, and is
            // freed, when that handler returns or its content stream moves on.
            return reader.cancel(reason);
          },
        },
        // The body is produced on demand
        { highWaterMark: 0 }
      );

      const transformed = new Response(readable, response);
      // The length of the rewritten body isn't known
      transformed.headers.delete("Content-Length");
      return transformed;
    }
  };
}
