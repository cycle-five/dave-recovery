// Renders explainer.html to an MP4 by stepping its render(t) through headless Chromium.
//   node video/render.mjs [out.mp4]            full video
//   node video/render.mjs --stills 3,12,25     PNG stills at those seconds, into video/stills/
// Needs chromium (or CHROME=/path/to/chrome) and ffmpeg on PATH.
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const FPS = 30, W = 1920, H = 1080, PORT = 9377;
const args = process.argv.slice(2);
const stillsAt = args[0] === "--stills" ? args[1].split(",").map(Number) : null;
const out = stillsAt ? null : args[0] || join(here, "dave-recovery-explainer.mp4");

const chrome = spawn(process.env.CHROME || "chromium", [
  "--headless=new", `--remote-debugging-port=${PORT}`, `--window-size=${W},${H}`, "--hide-scrollbars",
  "--force-device-scale-factor=1", `--user-data-dir=${join(here, ".chrome-profile")}`,
  pathToFileURL(join(here, "explainer.html")).href,
], { stdio: "ignore" });

async function target() {
  for (let i = 0; i < 50; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      const page = list.find(p => p.type === "page" && p.url.endsWith("explainer.html"));
      if (page) return page.webSocketDebuggerUrl;
    } catch { /* not up yet */ }
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error("chromium did not start");
}

const ws = new WebSocket(await target());
await new Promise(r => ws.addEventListener("open", r));
let seq = 0;
const pending = new Map();
ws.addEventListener("message", ev => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
});
const send = (method, params = {}) => new Promise((res, rej) => {
  const id = ++seq;
  pending.set(id, m => (m.error ? rej(new Error(method + ": " + m.error.message)) : res(m.result)));
  ws.send(JSON.stringify({ id, method, params }));
});
const evalJs = async expression => (await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result.value;
const shot = async t => {
  await evalJs(`render(${t})`);
  return Buffer.from((await send("Page.captureScreenshot", { format: "png" })).data, "base64");
};

await send("Emulation.setDeviceMetricsOverride", { width: W, height: H, deviceScaleFactor: 1, mobile: false });
await evalJs("document.fonts.ready.then(() => true)");
const duration = await evalJs("DURATION");

try {
  if (stillsAt) {
    mkdirSync(join(here, "stills"), { recursive: true });
    for (const t of stillsAt) writeFileSync(join(here, "stills", `t${String(t).padStart(5, "0")}.png`), await shot(t));
    console.log(`wrote ${stillsAt.length} stills (video is ${duration}s)`);
  } else {
    const ff = spawn("ffmpeg", ["-y", "-loglevel", "error", "-f", "image2pipe", "-framerate", String(FPS), "-c:v", "png", "-i", "-",
      "-c:v", "libx264", "-preset", "slow", "-crf", "16", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-an", out],
      { stdio: ["pipe", "inherit", "inherit"] });
    const frames = Math.round(duration * FPS);
    for (let i = 0; i < frames; i++) {
      if (!ff.stdin.write(await shot(i / FPS))) await new Promise(r => ff.stdin.once("drain", r));
      if (i % 300 === 0) console.log(`frame ${i}/${frames}`);
    }
    ff.stdin.end();
    await new Promise(r => ff.on("close", r));
    console.log(`wrote ${out} (${duration}s, ${frames} frames)`);
  }
} finally {
  ws.close();
  chrome.kill();
}
