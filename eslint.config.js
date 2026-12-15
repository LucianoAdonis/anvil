// ESLint for src/: hook rules (so the `react-hooks/exhaustive-deps` comments in the code mean
// something), and a reason required for an empty callback such as `.catch(() => {})`: write
// `.catch(() => { /* ignore: why */ })`. Type checks stay with `pnpm typecheck`.
import js from "@eslint/js";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";

export default tseslint.config(
  { ignores: ["dist/**", "site/**", "src-tauri/**", "target/**", "convex/_generated/**", "node_modules/**"] },
  {
    files: ["src/**/*.{ts,tsx}"],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    plugins: { "react-hooks": reactHooks },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
      // An empty function needs a comment saying why (a swallowed promise rejection hides lost
      // data; see review finding 14-8). Existing ones are warnings to work down.
      "no-empty-function": "off",
      "@typescript-eslint/no-empty-function": ["warn", { allow: [] }],
      "no-empty": ["warn", { allowEmptyCatch: false }],
      // TypeScript checks these already (noUnusedLocals, strict).
      "@typescript-eslint/no-unused-vars": "off",
      "no-undef": "off",
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-require-imports": "off",
      "@typescript-eslint/no-empty-object-type": "off",
    },
  },
  {
    files: ["src/**/*.test.{ts,tsx}", "src/test/**"],
    rules: { "@typescript-eslint/no-empty-function": "off", "no-empty": "off" },
  },
);
