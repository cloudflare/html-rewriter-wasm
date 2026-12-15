# `html-rewriter-wasm`

An implementation of
[HTMLRewriter](https://developers.cloudflare.com/workers/runtime-apis/html-rewriter)
using a WebAssembly version of
[lol-html](https://github.com/cloudflare/lol-html/). This was primarily written
for [🔥 Miniflare](https://github.com/mrbbot/miniflare), but may be useful for
other projects too. Many thanks to [@inikulin](https://github.com/inikulin) for
their work on
[lol-html's JavaScript API](https://github.com/cloudflare/lol-html/tree/master/js-api)
which this package's Rust code is based on.

## Features

- 🔋 Supports all handler types, properties and methods
- ⏰ Supports synchronous and asynchronous handlers
- 📌 Supports class handlers with correctly bound methods
- 🌊 Supports streams and responses as content

## Usage

```js
import { HTMLRewriter } from "html-rewriter-wasm";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

let output = "";
const rewriter = new HTMLRewriter((outputChunk) => {
  output += decoder.decode(outputChunk);
});

rewriter.on("p", {
  element(element) {
    element.setInnerContent("new");
  },
});

try {
  await rewriter.write(encoder.encode("<p>old</p>"));
  await rewriter.end();
  console.log(output); // <p>new</p>
} finally {
  rewriter.free(); // Remember to free memory
}
```

See [test/index.ts](./test/index.ts) for a more traditional `HTMLRewriter`
implementation that doesn't have the caveats listed below, but restricts input
and output to strings.

To enable the
[`html_rewriter_treats_esi_include_as_void_tag`](https://developers.cloudflare.com/workers/platform/compatibility-dates#htmlrewriter-handling-of-esiinclude)
compatibility flag, set `enableEsiTags` when constructing the `HTMLRewriter`:

```js
const rewriter = new HTMLRewriter((outputChunk) => { ... }, {
  enableEsiTags: true,
});
```

Methods that insert content, like `append` or `replace`, also take a
`ReadableStream` or a `Response` instead of a string. The rewriter writes the
stream to the output as its chunks arrive, without buffering all of it first.
`write` and `end` resolve once the streams they reached have been written:

```js
rewriter.on("main", {
  async element(element) {
    const response = await fetch("https://example.com/fragment");
    element.append(response, { html: true });
  },
});
```

Streams must consist of `Uint8Array` chunks of UTF-8 encoded text. If a stream
fails, `write` or `end` reject with its error. Streams that the rewriter doesn't
read to their end, because it failed or because their content was replaced, are
cancelled.

The output sink can return a `Promise` to hold up a stream of content: the
rewriter waits for it before it reads the stream's next chunk, so that the
stream is read only as fast as the output is consumed. If that promise is
rejected, the rewriter fails with its reason, and cancels the stream. Other
output isn't held up.

## Caveats

- Once `write` or `end` has been called, you cannot add any more handlers. You
  must register all handlers before you start transforming:

  ```js
  const rewriter = new HTMLRewriter(...);

  // ❌
  rewriter.on("h1", { ... });
  await rewriter.write(encoder.encode("<h1>1</h1"));
  rewriter.on("p", { ... }); // not allowed
  await rewriter.write(encoder.encode("<p>2</p>"));

  // ✅
  rewriter.on("h1", { ... });
  rewriter.on("p", { ... });
  await rewriter.write(encoder.encode("<h1>1</h1"));
  await rewriter.write(encoder.encode("<p>2</p>"));
  ```

- `end` may only be called once per `HTMLRewriter` instance. This means you must
  create a new `HTMLRewriter` instance for each transformation:

  ```js
  // ❌
  const rewriter = new HTMLRewriter(...);
  await rewriter.end();
  await rewriter.end(); // not allowed

  // ✅
  const rewriter1 = new HTMLRewriter(...);
  await rewriter1.end();
  const rewriter2 = new HTMLRewriter(...);
  await rewriter2.end();
  ```

- When using `async` handlers, you must always `await` calls to `write` and
  `end` before calling them again. In other words, you cannot have concurrent
  `write` and `end` calls:

  ```js
  const rewriter = new HTMLRewriter(...).on("p", {
    async element(element) {
      await fetch(...);
      element.setInnerContent("new");
    }
  });

  // ❌
  rewriter.write(encoder.encode("<p>1</p>"));
  rewriter.write(encoder.encode("<p>2</p>")); // not allowed

  // ❌
  const promise1 = rewriter.write(encoder.encode("<p>1</p>"));
  const promise2 = rewriter.write(encoder.encode("<p>2</p>"));
  await Promise.all([promise1, promise2]); // not allowed

  // ✅
  await rewriter.write(encoder.encode("<p>1</p>"));
  await rewriter.write(encoder.encode("<p>2</p>"));
  ```

## Internals

`lol-html` doesn't natively support asynchronous handlers. Instead, whenever a
handler returns a `Promise`, or a stream of content is waiting for its next
chunk, we have to unwind the WebAssembly stack into temporary storage, wait for
the promise to resolve, then rewind the stack and continue parsing. This
temporary storage is per `HTMLRewriter` instance, hence we cannot have
concurrent `write` and `end` calls on the same instance. Different instances can
be suspended at the same time, as each one also runs on its own stack in
WebAssembly memory. We use the
[Asyncify](https://github.com/WebAssembly/binaryen/blob/main/src/passes/Asyncify.cpp)
feature of [Binaryen](https://github.com/WebAssembly/binaryen) to implement
this. See
[this article](https://kripken.github.io/blog/wasm/2019/07/16/asyncify.html) for
more details.

## Building

You can build the package by running `npm run build`. You must do this prior to
running tests with `npm test`.

You need:

- [rustup](https://rustup.rs/), which installs the version of Rust set in
  `rust-toolchain.toml`
- `wasm-bindgen-cli`, in exactly the version of the `wasm-bindgen` crate in
  `Cargo.toml`
- `wasm-opt` from [Binaryen](https://github.com/WebAssembly/binaryen), version
  134 or later

```shell
$ cargo install wasm-bindgen-cli@0.2.130 --locked
$ npm run build
$ npm test
```

The build runs Asyncify on the WebAssembly module before `wasm-bindgen`
processes it. Asyncify doesn't support reference types, and the module only uses
them once `wasm-bindgen` has added them.

## License

`html-rewriter-wasm` uses [lol-html](https://github.com/cloudflare/lol-html/)
which is BSD 3-Clause licensed:

```
Copyright (C) 2019, Cloudflare, Inc.
All rights reserved.

Redistribution and use in source and binary forms, with or without modification,
are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice,
this list of conditions and the following disclaimer in the documentation and/or
other materials provided with the distribution.

3. Neither the name of the copyright holder nor the names of its contributors
may be used to endorse or promote products derived from this software without
specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR
ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
(INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;
LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON
ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```
