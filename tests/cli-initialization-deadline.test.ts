import { expect, test } from "bun:test";
import { connectSwarmForge } from "../src/cli/client";
import { createHttpHandler } from "../src/http";
import { harness } from "./helpers";

test("malformed endpoints never expose the original input", async () => {
  const marker = "synthetic-malformed-endpoint-marker";
  let error: unknown;
  try {
    await connectSwarmForge("http://[" + marker, marker);
  } catch (cause) {
    error = cause;
  }
  expect(error).toBeInstanceOf(Error);
  expect(String(error)).not.toContain(marker);
  expect(Object.hasOwn(error as object, "input")).toBe(false);
});

test.each([
  ["127.0.0.1", "127.0.0.1"],
  ["127.0.0.2", "127.0.0.2"],
  ["127.0.0.1", "[::ffff:127.0.0.1]"],
])(
  "stalled loopback initialization at %s via %s aborts without exposing the bearer",
  async (hostname, endpointHostname) => {
    const token = "synthetic-local-test-bearer";
    let observedAbort = false;
    const server = Bun.serve({
      hostname,
      port: 0,
      fetch: (request) =>
        new Promise<Response>((resolve) => {
          const timer = setTimeout(() => resolve(new Response("late")), 6000);
          request.signal.addEventListener(
            "abort",
            () => {
              observedAbort = true;
              clearTimeout(timer);
              resolve(new Response("closed"));
            },
            { once: true },
          );
        }),
    });
    const start = performance.now();
    try {
      let error: unknown;
      try {
        await connectSwarmForge(
          `http://${endpointHostname}:${server.port}/mcp`,
          token,
        );
      } catch (cause) {
        error = cause;
      }
      expect(error).toBeInstanceOf(Error);
      expect(String(error)).not.toContain(token);
      expect(performance.now() - start).toBeLessThan(3500);
      for (let i = 0; i < 20 && !observedAbort; i++) await Bun.sleep(25);
      expect(observedAbort).toBe(true);
    } finally {
      await server.stop(true);
    }
  },
  9000,
);

test("a successful handshake does not time-limit later tool calls", async () => {
  const h = harness();
  const handler = createHttpHandler(h.coordinator);
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (request.method === "POST") {
        const body = (await request.clone().json()) as { method?: string };
        if (body.method === "tools/call") await Bun.sleep(2200);
      }
      return handler(request);
    },
  });
  try {
    const client = await connectSwarmForge(
      `http://127.0.0.1:${server.port}/mcp`,
    );
    try {
      expect(await client.overview()).toBeDefined();
    } finally {
      await client.close();
    }
  } finally {
    await server.stop(true);
    h.store.close();
  }
}, 9000);
