import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/**
 * The page of `neithly-studio extension preview`: the screen components of the console, drawn from
 * a folder with a network of their own (src/preview), built apart so that the console does not carry
 * it. `pnpm --filter @repo/web build:preview` writes it to dist-preview, which the command embeds.
 */
export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    {
      // The user guide of the console is reached through the shared i18n and guide modules; its
      // images are 70 files and 4 MB the preview never shows, so they are left out of the build.
      name: "preview-without-guide-images",
      generateBundle(_options, bundle) {
        for (const name of Object.keys(bundle)) if (name.endsWith(".webp")) delete bundle[name];
      },
    },
  ],
  // The images of the user guide are not part of a screen.
  publicDir: false,
  resolve: { alias: [{ find: /^#src\//, replacement: "/src/" }] },
  build: {
    // The licences of the bundled libraries ask to go with their code: the command carries them.
    license: { fileName: "licenses.md" },
    outDir: "dist-preview",
    emptyOutDir: true,
    rollupOptions: { input: "preview.html" },
  },
});
