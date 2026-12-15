import { cases } from "./cases.mjs";

/**
 * Runs every case with the given `HTMLRewriter`.
 * @returns {Promise<Record<string, unknown>>} the result of each case, in the
 * form of `expected.json`
 */
export async function runCases(HTMLRewriter) {
  const results = {};
  for (const [name, run] of Object.entries(cases)) {
    let timeout;
    try {
      results[name] = await Promise.race([
        run(HTMLRewriter),
        new Promise((resolve) => {
          timeout = setTimeout(() => resolve("timed out"), 5000);
        }),
      ]);
    } catch (e) {
      results[name] = `failed: ${e?.stack ?? e}`;
    }
    clearTimeout(timeout);
  }
  // As it is after a trip through JSON, like the expected results
  return JSON.parse(JSON.stringify(results));
}
