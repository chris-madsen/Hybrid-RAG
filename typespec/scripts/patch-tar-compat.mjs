/*
 * TypeSpec 1.18.0 imports the tar/extract subpath, removed by the security-fixed tar 8 API.
 * The root export is the same upstream extract function; remove this adapter when TypeSpec updates.
 */
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const compilerPackagePath = resolve("node_modules/@typespec/compiler/package.json");
const tarPackagePath = resolve("node_modules/tar/package.json");
const compiler = JSON.parse(await readFile(compilerPackagePath, "utf8"));
const tar = JSON.parse(await readFile(tarPackagePath, "utf8"));
if (compiler.version !== "1.18.0" || tar.version !== "8.0.4") {
  throw new Error("TypeSpec tar compatibility patch requires @typespec/compiler 1.18.0 and tar 8.0.4");
}

const modulePath = resolve("node_modules/@typespec/compiler/dist/src/package-manger/npm-package-download.js");
const original = 'import { extract as tarX } from "tar/extract";';
const compatible = 'import { extract as tarX } from "tar";';
const source = await readFile(modulePath, "utf8");
const count = source.split(original).length - 1;
if (count === 0 && source.includes(compatible)) {
  process.stdout.write("TypeSpec tar import already patched.\n");
} else if (count === 1) {
  await writeFile(modulePath, source.replace(original, compatible), "utf8");
  process.stdout.write("Patched TypeSpec's tar import to the tar 8 root export.\n");
} else {
  throw new Error("Unexpected TypeSpec tar import shape; refusing to patch a different implementation");
}
