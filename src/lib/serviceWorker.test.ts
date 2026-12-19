import { describe, expect, it, vi } from "vitest";
import source from "../../public/sw.js?raw";

function testWorker() {
  const cache = { match: vi.fn(), put: vi.fn() };
  const caches = { open: vi.fn().mockResolvedValue(cache) };
  const fetch = vi.fn().mockResolvedValue(new Response("fresh"));
  const addEventListener = vi.fn();
  const origin = "https://weblua.com";
  new Function("self", "caches", "fetch", source)({ addEventListener, location: { origin } }, caches, fetch);
  const handler = addEventListener.mock.calls.find(([type]) => type === "fetch")![1];
  const load = async (path: string) => {
    const respondWith = vi.fn();
    const waitUntil = vi.fn();
    handler({ request: new Request(origin + path), respondWith, waitUntil });
    const response = await respondWith.mock.calls[0][0];
    await Promise.all(waitUntil.mock.calls.map(([promise]) => promise));
    return response.text();
  };
  return { caches, cache, fetch, load };
}

describe("offline cache", () => {
  it.each(["/lua", "/assets/app.js"])("keeps a successful response when a write fails for %s", async (path) => {
    const { cache, load } = testWorker();
    cache.put.mockRejectedValue(new Error("quota"));
    if (path === "/lua") cache.match.mockResolvedValue(new Response("old"));
    expect(await load(path)).toBe("fresh");
    expect(cache.put).toHaveBeenCalledOnce();
  });
  it("falls back to the network if Cache Storage is blocked", async () => {
    const { caches, load } = testWorker();
    caches.open.mockRejectedValue(new Error("blocked"));
    expect(await load("/assets/code.js")).toBe("fresh");
  });
  it("serves a cached document when offline and prefers cached hashed assets", async () => {
    const { cache, fetch, load } = testWorker();
    cache.match.mockImplementation(() => new Response("cached"));
    fetch.mockRejectedValue(new Error("offline"));
    expect(await load("/assets/editor.js")).toBe("cached");
    expect(await load("/playground")).toBe("cached");
    expect(fetch).toHaveBeenCalledOnce();
  });
});
