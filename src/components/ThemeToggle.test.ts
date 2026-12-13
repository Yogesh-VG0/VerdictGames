import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import ThemeToggle from "./ThemeToggle";

it("renders the visible theme icon before browser hydration", () => {
  const markup = renderToStaticMarkup(createElement(ThemeToggle));
  expect(markup).toContain('aria-label="Switch to light mode"');
  expect(markup).toContain('tabindex="0"');
  expect(markup).toContain("lucide-sun");
  expect(markup).not.toContain("opacity:0");
});
