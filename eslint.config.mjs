import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    files: [
      "ops/catalogue/publication/run-hosted-pair.mjs",
      "ops/catalogue/publication/*-pair*.mjs",
      "ops/catalogue/publication/*-lanes.mjs",
      "ops/catalogue/publication/application-services.mjs",
      "ops/catalogue/publication/hosted-page-inputs.mjs",
      "ops/catalogue/publication/verify-private-release.mjs",
      "ops/catalogue/renderer/*.mjs",
    ],
    rules: { "no-undef": "error" },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
