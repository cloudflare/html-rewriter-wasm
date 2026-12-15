// Runs the cases with the `HTMLRewriter` that's built into workerd, and checks
// that `expected.json` is what it returns: `npm run test:workerd`.
// To record the results of new or changed cases: `npm run test:workerd -- --update`
import assert from "node:assert";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const expectedPath = path.join(here, "expected.json");
const workerd = createRequire(import.meta.url)("workerd").default;

const port = await new Promise((resolve) => {
  const server = createServer().listen(0, "127.0.0.1", () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});

const dir = mkdtempSync(path.join(tmpdir(), "html-rewriter-wasm-"));
writeFileSync(
  path.join(dir, "worker.mjs"),
  `import { runCases } from "./run.mjs";
export default {
  async fetch() {
    return Response.json(await runCases(HTMLRewriter));
  },
};
`
);
for (const file of ["run.mjs", "cases.mjs"]) {
  writeFileSync(path.join(dir, file), readFileSync(path.join(here, file)));
}
writeFileSync(
  path.join(dir, "config.capnp"),
  `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [(name = "main", worker = .worker)],
  sockets = [(name = "http", address = "127.0.0.1:${port}", http = (), service = "main")],
);
const worker :Workerd.Worker = (
  modules = [
    (name = "worker.mjs", esModule = embed "worker.mjs"),
    (name = "run.mjs", esModule = embed "run.mjs"),
    (name = "cases.mjs", esModule = embed "cases.mjs"),
  ],
  compatibilityDate = "2026-12-01",
);
`
);

const child = spawn(workerd, ["serve", path.join(dir, "config.capnp")], {
  stdio: ["ignore", "inherit", "inherit"],
});
let results;
try {
  for (let attempt = 0; results === undefined; attempt++) {
    try {
      results = await (await fetch(`http://127.0.0.1:${port}/`)).json();
    } catch (e) {
      if (attempt === 50) throw e;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
} finally {
  child.kill();
  rmSync(dir, { recursive: true });
}

if (process.argv.includes("--update")) {
  writeFileSync(expectedPath, JSON.stringify(results, null, 2) + "\n");
  console.log(`Updated ${path.relative(process.cwd(), expectedPath)}`);
} else {
  assert.deepStrictEqual(
    results,
    JSON.parse(readFileSync(expectedPath, "utf8"))
  );
  console.log(
    `workerd returns the expected result for all ${
      Object.keys(results).length
    } cases`
  );
}
