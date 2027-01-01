// Only a disposable local simulator exposes this inspector. No app endpoint,
// heap snapshot, forced collection or reader data is needed.
import { writeFileSync, createWriteStream } from "node:fs";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";

export async function observeMemory(port, file, profile) {
  const origin = "http://127.0.0.1:" + port;
  let socket;
  for (let tries = 0; tries < 40; tries++) {
    const list = await fetch(origin + "/json/list")
      .then((r) => r.json())
      .catch(() => []);
    const target = list.find((p) => p.webSocketDebuggerUrl);
    if (target) {
      const url = new URL(target.webSocketDebuggerUrl);
      socket = new WebSocket("ws://127.0.0.1:" + port + url.pathname + url.search, { headers: { origin } });
      await once(socket, "open", { signal: AbortSignal.timeout(5000) });
      break;
    }
    await wait(125);
  }
  if (!socket) throw Error("Local inspector unavailable");
  let contextId,
    seq = 0,
    stopped = false,
    phase = "conversion";
  const pending = new Map();
  socket.onclose = () => {
    for (const reply of pending.values()) reply.reject(Error("Local inspector disconnected"));
    pending.clear();
  };
  socket.onmessage = ({ data }) => {
    const { id, result, error, method, params } = JSON.parse(data);
    if (method === "Runtime.executionContextCreated" && params.context.name === "Worker") contextId = params.context.id;
    const reply = pending.get(id);
    if (reply) {
      pending.delete(id);
      if (error) reply.reject(Error(error.message));
      else reply.resolve(result);
    }
  };
  function request(method, params = {}) {
    if (socket.readyState !== WebSocket.OPEN) throw Error("Local inspector disconnected");
    const id = ++seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(Error("Inspector timeout: " + method));
      }, 15000);
      pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }
  let output;
  try {
    await request("Runtime.enable");
    output = createWriteStream(file, { flags: "wx", mode: 0o600 });
    await once(output, "open");
  } catch (error) {
    socket.close();
    throw error;
  }
  let profiling = false,
    error;
  output.on("error", (e) => {
    error = e;
    stopped = true;
  });
  async function sample() {
    while (!stopped) {
      const start = Date.now();
      const heap = await request("Runtime.getHeapUsage");
      const metrics = contextId ? await request("Runtime.evaluate", { contextId, expression: "globalThis.__kakuStats", returnByValue: true }) : {};
      output.write(JSON.stringify({ time: Date.now(), phase, ...heap, stats: metrics.result?.value }) + "\n");
      await wait(Math.max(1, 100 - (Date.now() - start)));
    }
  }
  const sampling = sample().catch((e) => {
    console.error(e.message);
    error = e;
  });
  return {
    async mark(name) {
      phase = name;
      if (name === "writing" && profile) {
        await request("HeapProfiler.enable");
        const include = profile === "all";
        await request("HeapProfiler.startSampling", {
          samplingInterval: 32768,
          includeObjectsCollectedByMajorGC: include,
          includeObjectsCollectedByMinorGC: include,
        });
        profiling = true;
      }
    },
    async close() {
      stopped = true;
      try {
        await sampling;
        if (error) throw error;
        if (profiling) {
          const { profile: data } = await request("HeapProfiler.stopSampling");
          writeFileSync(file + ".profile", JSON.stringify(data), { flag: "wx", mode: 0o600 });
        }
      } finally {
        socket.close();
        if (!output.destroyed) {
          output.end();
          await once(output, "finish");
        }
      }
    },
  };
}
