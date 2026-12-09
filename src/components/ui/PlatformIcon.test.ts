import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { getFilterPlatforms, PlatformMarks } from "./PlatformIcon";

describe("platform marks", () => {
  it("lists a canonical platform once in each overflow label", () => {
    const markup = renderToStaticMarkup(
      createElement(PlatformMarks, { platforms: ["PC", "PS5", "Xbox Series X", "NS2", "Nintendo Switch 2"] }),
    );
    expect(markup).toContain('title="Nintendo Switch 2"');
    expect(markup).toContain("Also on Nintendo Switch 2</span>");
    expect(markup).toContain(">+1</span>");
    expect(markup).not.toContain("Nintendo Switch 2, Nintendo Switch 2");
  });

  it("preserves both Switch versions and separate filter semantics", () => {
    const markup = renderToStaticMarkup(createElement(PlatformMarks, { platforms: ["Switch", "Switch 2"] }));
    expect(markup).toContain('aria-label="Nintendo Switch, Nintendo Switch 2"');
    expect(markup.match(/role="img"/g)).toHaveLength(1);
    expect(getFilterPlatforms("Nintendo Switch")).toEqual(["Nintendo Switch", "Nintendo Switch 2"]);
    expect(getFilterPlatforms("Nintendo Switch 2")).toEqual(["Nintendo Switch 2"]);
  });
});
