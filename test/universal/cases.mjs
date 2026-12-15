// Behavior of `HTMLRewriter` that must be the same in the class backed by WebAssembly and in the
// runtimes that have it built in. Each case takes the class and returns a value
// that can be serialized as JSON; `expected.json` holds what workerd returns.

const encoder = new TextEncoder();

/** A stream of the given strings that records how it is used. */
function source(chunks, { failWith } = {}) {
  const log = { pulls: 0, cancelled: false };
  let i = 0;
  const stream = new ReadableStream(
    {
      pull(controller) {
        log.pulls++;
        if (i < chunks.length)
          return controller.enqueue(encoder.encode(chunks[i++]));
        if (failWith) return controller.error(failWith);
        controller.close();
      },
      cancel(reason) {
        log.cancelled = String(reason);
      },
    },
    { highWaterMark: 0 }
  );
  return { stream, log };
}

const tick = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Reads a body as text, through its stream. When that stream fails,
 * `Response.text()` reports the stream's error in some runtimes, and an error
 * of its own in others.
 */
async function read(response) {
  const decoder = new TextDecoder();
  let text = "";
  for (const reader = response.body.getReader(); ; ) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    text += decoder.decode(value, { stream: true });
  }
}

async function outcome(fn) {
  try {
    return { value: await fn() };
  } catch (e) {
    return { threw: e?.constructor?.name, message: e?.message };
  }
}

export const cases = {
  async "rewrites a response"(HTMLRewriter) {
    const res = new HTMLRewriter()
      .on("p", {
        element(element) {
          element.setAttribute("class", "a").append("!");
        },
      })
      .transform(new Response("<p>one</p><p>two</p>"));
    return await res.text();
  },

  async "returns itself from on() and onDocument()"(HTMLRewriter) {
    const rewriter = new HTMLRewriter();
    return [
      rewriter.on("p", {}) === rewriter,
      rewriter.onDocument({}) === rewriter,
    ];
  },

  async "has the shape of a class"(HTMLRewriter) {
    return {
      type: typeof HTMLRewriter,
      name: HTMLRewriter.name,
      length: HTMLRewriter.length,
      methods: ["on", "onDocument", "transform"].map((name) => [
        name,
        typeof HTMLRewriter.prototype[name],
      ]),
      ownKeys: Object.keys(new HTMLRewriter()),
      withoutNew: await outcome(() => HTMLRewriter()).then((o) => o.threw),
    };
  },

  async "keeps the status and headers"(HTMLRewriter) {
    const res = new HTMLRewriter().transform(
      new Response("<p>x</p>", {
        status: 404,
        statusText: "Nope",
        headers: {
          "content-type": "text/html; charset=utf-8",
          "x-custom": "1",
        },
      })
    );
    return {
      status: res.status,
      statusText: res.statusText,
      ok: res.ok,
      contentType: res.headers.get("content-type"),
      custom: res.headers.get("x-custom"),
      body: await res.text(),
    };
  },

  async "returns a new response"(HTMLRewriter) {
    const original = new Response("<p>x</p>");
    const res = new HTMLRewriter().transform(original);
    const result = {
      same: res === original,
      isResponse: res instanceof Response,
    };
    await res.text();
    result.originalUsed = original.bodyUsed;
    result.readOriginal = (await outcome(() => original.text())).threw;
    return result;
  },

  async "passes a response without a body through"(HTMLRewriter) {
    let ended = false;
    const original = new Response(null, {
      status: 204,
      headers: { "x-custom": "1" },
    });
    const res = new HTMLRewriter()
      .onDocument({ end: () => void (ended = true) })
      .transform(original);
    return {
      same: res === original,
      status: res.status,
      custom: res.headers.get("x-custom"),
      bodyIsNull: res.body === null,
      text: await res.text(),
      ended,
    };
  },

  async "runs the end handler for an empty body"(HTMLRewriter) {
    const res = new HTMLRewriter()
      .onDocument({
        end: (end) => void end.append("<!--end-->", { html: true }),
      })
      .transform(new Response(""));
    return await res.text();
  },

  async "leaves content that no handler matches as it is"(HTMLRewriter) {
    const html =
      "<!doctype html><html><body><p>é\u{1f600}</p><!-- c --></body></html>";
    return (
      (await new HTMLRewriter()
        .on("i", {})
        .transform(new Response(html))
        .text()) === html
    );
  },

  async "calls document handlers"(HTMLRewriter) {
    const seen = [];
    const res = new HTMLRewriter()
      .onDocument({
        doctype: (doctype) => void seen.push(["doctype", doctype.name]),
        comments: (comment) => void seen.push(["comment", comment.text]),
        text: (text) => text.text && void seen.push(["text", text.text]),
        end: (end) => void seen.push(["end"]),
      })
      .transform(new Response("<!doctype html><!--c-->t"));
    await res.text();
    return seen;
  },

  async "awaits async handlers"(HTMLRewriter) {
    const res = new HTMLRewriter()
      .on("p", {
        async element(element) {
          await tick(5);
          element.setInnerContent("late");
        },
      })
      .transform(new Response("<p>a</p><p>b</p>"));
    return await res.text();
  },

  async "takes a stream as content"(HTMLRewriter) {
    const res = new HTMLRewriter()
      .on("p", {
        element(element) {
          element.append(source(["<b>stre", "amed</b>"]).stream, {
            html: true,
          });
        },
      })
      .transform(new Response("<p>a</p>"));
    return await res.text();
  },

  async "takes a response as content"(HTMLRewriter) {
    const res = new HTMLRewriter()
      .on("p", {
        element(element) {
          element.replace(new Response("<i>r</i>"), { html: true });
        },
      })
      .transform(new Response("<p>a</p>!"));
    return await res.text();
  },

  async "fails the body when a handler throws"(HTMLRewriter) {
    const { stream, log } = source(["<p>a</p>", "<p>b</p>", "<p>c</p>"]);
    const res = new HTMLRewriter()
      .on("p", {
        element() {
          throw new RangeError("handler failed");
        },
      })
      .transform(new Response(stream));
    const result = await outcome(() => read(res));
    await tick();
    return {
      ...result,
      status: res.status,
      sourceCancelled: log.cancelled !== false,
    };
  },

  async "fails the body when an async handler rejects"(HTMLRewriter) {
    const res = new HTMLRewriter()
      .on("p", {
        async element() {
          await tick(5);
          throw new RangeError("handler rejected");
        },
      })
      .transform(new Response("<p>a</p>"));
    return await outcome(() => read(res));
  },

  async "fails the body when the source fails"(HTMLRewriter) {
    const { stream } = source(["<p>a</p>"], {
      failWith: new RangeError("source failed"),
    });
    const res = new HTMLRewriter().on("p", {}).transform(new Response(stream));
    return await outcome(() => read(res));
  },

  async "cancels the source when the body is cancelled"(HTMLRewriter) {
    const { stream, log } = source(["<p>a</p>", "<p>b</p>", "<p>c</p>"]);
    const res = new HTMLRewriter().on("p", {}).transform(new Response(stream));
    const reader = res.body.getReader();
    await reader.read();
    await reader.cancel("enough");
    await tick();
    return { cancelled: log.cancelled !== false };
  },

  async "can be cancelled while an async handler is pending"(HTMLRewriter) {
    let release;
    let entered;
    const inHandler = new Promise((resolve) => (entered = resolve));
    const res = new HTMLRewriter()
      .on("b", {
        async element(element) {
          entered();
          await new Promise((resolve) => (release = resolve));
          element.setAttribute("late", "");
        },
      })
      .transform(
        new Response(source(["<p>a</p>", "<b>b</b>", "<p>c</p>"]).stream)
      );
    const reader = res.body.getReader();
    await reader.read();
    // Asks for more, so that the next chunk is rewritten
    reader.read().catch(() => {});
    await inHandler;
    const cancelled = reader.cancel("enough").then(() => "cancelled");
    await tick();
    release();
    const result = await cancelled;
    await tick();
    // The rewriter is still usable afterwards
    const next = await new HTMLRewriter()
      .on("p", { element: (e) => void e.setAttribute("ok", "") })
      .transform(new Response("<p></p>"))
      .text();
    return [result, next];
  },

  async "reads the source only as fast as the body is read"(HTMLRewriter) {
    const chunks = Array.from({ length: 50 }, (_, i) => `<p>${i}</p>`);
    const { stream, log } = source(chunks);
    const res = new HTMLRewriter().on("p", {}).transform(new Response(stream));
    await tick(50);
    const pullsBeforeReading = log.pulls;
    const text = await res.text();
    return {
      limited: pullsBeforeReading < 10,
      complete: text === chunks.join(""),
    };
  },

  async "transforms several responses, also at the same time"(HTMLRewriter) {
    const rewriter = new HTMLRewriter().on("p", {
      async element(element) {
        const id = element.getAttribute("id");
        await tick(id === "a" ? 15 : 1);
        element.setInnerContent(id);
      },
    });
    const responses = ["a", "b", "c"].map((id) =>
      rewriter.transform(new Response(`<p id="${id}"></p><p id="${id}"></p>`))
    );
    return await Promise.all(responses.map((res) => res.text()));
  },

  async "uses the handlers registered when the response is transformed"(
    HTMLRewriter
  ) {
    const rewriter = new HTMLRewriter().on("p", {
      element: (e) => void e.setAttribute("first", ""),
    });
    const res = rewriter.transform(new Response("<p></p>"));
    rewriter.on("p", { element: (e) => void e.setAttribute("second", "") });
    return [
      await res.text(),
      await rewriter.transform(new Response("<p></p>")).text(),
    ];
  },

  async "calls handlers with the handlers object as this"(HTMLRewriter) {
    const handlers = {
      prefix: "x-",
      element(element) {
        element.setAttribute("this", String(this === handlers));
      },
    };
    return await new HTMLRewriter()
      .on("p", handlers)
      .transform(new Response("<p></p>"))
      .text();
  },

  async "rejects an invalid selector"(HTMLRewriter) {
    const rewriter = new HTMLRewriter();
    const atOn = await outcome(
      () => void rewriter.on("p:::", { element() {} })
    );
    const atTransform = atOn.threw
      ? null
      : await outcome(() => void rewriter.transform(new Response("<p></p>")));
    const atRead = atOn.threw
      ? null
      : await outcome(() => read(rewriter.transform(new Response("<p></p>"))));
    return { atOn, atTransform, atRead };
  },

  async "rejects what is not a response"(HTMLRewriter) {
    const rewriter = new HTMLRewriter();
    const results = {};
    for (const [name, value] of [
      ["undefined", undefined],
      ["null", null],
      ["string", "<p></p>"],
      ["object", { body: null }],
      ["stream", new Response("<p></p>").body],
    ]) {
      results[name] =
        (await outcome(() => void rewriter.transform(value))).threw ??
        "no error";
    }
    return results;
  },

  async "rejects handlers that are not an object"(HTMLRewriter) {
    const rewriter = new HTMLRewriter();
    const results = {};
    for (const [name, value] of [
      ["undefined", undefined],
      ["null", null],
      ["string", "handlers"],
      ["function", () => {}],
    ]) {
      results[name] = [
        (await outcome(() => void rewriter.on("p", value))).threw ?? "no error",
        (await outcome(() => void rewriter.onDocument(value))).threw ??
          "no error",
      ];
    }
    return results;
  },

  async "rejects a body that was already used"(HTMLRewriter) {
    const response = new Response("<p></p>");
    await response.text();
    return (
      (await outcome(() => void new HTMLRewriter().transform(response)))
        .threw ?? "no error"
    );
  },
};
