// Converts a Gaussian splat .ply (Brush, gsplat, Postshot, ...) to .spz with Spark's own encoder.
// Usage: node tools/capture/ply-to-spz.mjs input.ply [output.spz] [--version 2|3]
import { readFile, writeFile } from "node:fs/promises";
import { transcodeSpz } from "@sparkjsdev/spark";

const rawArgs = process.argv.slice(2);
let version;
const positional = [];
for (let i = 0; i < rawArgs.length; i++) {
  if (rawArgs[i] === "--version" && rawArgs[i + 1]) {
    const parsed = Number(rawArgs[++i]);
    if (parsed !== 2 && parsed !== 3) {
      console.error(`Unsupported --version "${parsed}". Expected 2 or 3.`);
      process.exit(2);
    }
    version = parsed;
  } else {
    positional.push(rawArgs[i]);
  }
}
const [input, outputArg] = positional;
if (!input) {
  console.error("Usage: node tools/capture/ply-to-spz.mjs input.ply [output.spz] [--version 2|3]");
  process.exit(2);
}
const output = outputArg ?? input.replace(/\.ply$/i, "") + ".spz";

const started = Date.now();
const fileBytes = new Uint8Array(
  await readFile(input).catch((err) => {
    console.error(`Cannot read ${input}: ${err.code === "ENOENT" ? "no such file" : err.message}`);
    process.exit(1);
  }),
);
// Spark compiles its wasm in the background on import and exports no promise for it, so retry until it is ready.
async function transcode(options) {
  for (let waited = 0; ; waited += 50) {
    try {
      return await transcodeSpz(options);
    } catch (err) {
      if (waited > 10000 || !String(err?.message).includes("__wbindgen")) throw err;
      await new Promise((done) => setTimeout(done, 50));
    }
  }
}
const { fileBytes: spz } = await transcode({
  inputs: [{ fileBytes, pathOrUrl: input }],
  maxSh: 3,
  ...(version ? { version } : {}),
}).catch((err) => {
  console.error(`Cannot convert ${input}: ${err.message ?? err}`);
  process.exit(1);
});
await writeFile(output, spz);
const mb = (n) => (n / 1024 / 1024).toFixed(1);
console.log(`${input} (${mb(fileBytes.length)} MB) -> ${output} (${mb(spz.length)} MB) in ${((Date.now() - started) / 1000).toFixed(1)} s`);
