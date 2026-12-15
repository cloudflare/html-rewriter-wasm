# 🚧 Changelog

## Unreleased

- Update `lol-html` to 3.0.3
- Add `html-rewriter-wasm/universal`: the `HTMLRewriter` class of Cloudflare
  Workers, with `on()`, `onDocument()` and `transform(response)`, for every
  runtime. It is the built-in class in Cloudflare Workers and Bun, and one
  backed by WebAssembly in Node.js, Deno, browsers and service workers.
- Add `html-rewriter-wasm/polyfill`, which defines `HTMLRewriter` as a global
  where the runtime doesn't have it built in. The main entry point is unchanged.
- Add support for `ReadableStream`s and `Response`s as content, which are
  written to the output as they arrive
- Throw a `TypeError` when content is not a string, `ReadableStream` or
  `Response`
- Let the output sink return a `Promise` that holds up streams of content, for
  backpressure
- Fix memory corruption when multiple rewriters are suspended in async handlers
  at the same time
- Fix `free()` throwing, and the rewriter leaking, after an async handler
  rejects

## 0.4.1

- Throw `TypeError`s instead of `string`s on parser errors

## 0.4.0

- Add support for `Element#onEndTag`
- Add support for the
  [`html_rewriter_treats_esi_include_as_void_tag`](https://developers.cloudflare.com/workers/platform/compatibility-dates#htmlrewriter-handling-of-esiinclude)
  compatibility flag
- Throw a `TypeError` instead of a `string` when a content token is used outside
  the relevant content handler

## 0.3.3

- Make `Promise` detection for async handlers stricter

## 0.3.2

- Fix `Promise` detection for async handlers. `Promise`s in different realms
  will now be detected. Closes
  [issue #1](https://github.com/mrbbot/html-rewriter-wasm/issues/1).

## 0.3.1

- Change the return type of `Element#attributes` to `IterableIterator`
- Bind handlers' `this` in Rust

## 0.3.0

Initial Release
