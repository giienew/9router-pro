import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";

const eslintConfig = defineConfig([
  ...nextVitals,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Build outputs (gitignored): linting them reports minified-bundle
    // noise and drowns real findings in src/.
    ".next-cli-build/**",
    "cli/app/**",
    "cli/.build-home/**",
  ]),
]);

export default eslintConfig;
