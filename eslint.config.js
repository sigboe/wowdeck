import eslint from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    ignores: ["dist/**", "node_modules/**"],
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
    },
  },
  {
    // Guide F11: Steam's own opens a dialog or menu that can lack focus.
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/popupFocus.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "ImportDeclaration[source.value='@decky/ui'] > ImportSpecifier[imported.name=/^show(Modal|ContextMenu)$/]",
          message: "Import it from src/popupFocus.ts, so that it starts with focus.",
        },
      ],
    },
  },
);
