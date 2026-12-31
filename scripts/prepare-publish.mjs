import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "dist");

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(path.join(outDir, "frames_1080_crisp"), { recursive: true });
fs.copyFileSync(path.join(root, "index.html"), path.join(outDir, "index.html"));

for (const file of fs.readdirSync(path.join(root, "frames_1080_crisp"))) {
  if (file.endsWith(".webp")) {
    fs.copyFileSync(
      path.join(root, "frames_1080_crisp", file),
      path.join(outDir, "frames_1080_crisp", file)
    );
  }
}

console.log("Prepared clean static publish directory: dist/");
