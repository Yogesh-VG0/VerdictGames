import { unstable_getResponseFromNextConfig } from "next/experimental/testing/server";
import { expect, it } from "vitest";
import nextConfig from "../../../next.config";

it("redirects the Iron Gate Studio name to its existing signed hub", async () => {
  const response = await unstable_getResponseFromNextConfig({
    nextConfig,
    url: "https://www.verdict.games/developers/iron-gate-studio",
  });
  expect(response.status).toBe(308);
  expect(response.headers.get("location")).toBe("https://www.verdict.games/developers/dvoid");
});

it.each(["/developers/dvoid", "/developers/supergiant-games", "/api/developers/iron-gate-studio"])(
  "leaves %s outside the alias",
  async (path) => {
    const response = await unstable_getResponseFromNextConfig({
      nextConfig,
      url: `https://www.verdict.games${path}`,
    });
    expect(response.headers.get("location")).toBeNull();
  },
);
