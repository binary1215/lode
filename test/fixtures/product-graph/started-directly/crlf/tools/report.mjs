#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import { shared } from "../lib/extra.mjs";
function main() {
  return render();
}
function render() {
  return shared();
}
if (process.argv[1] === fileURLToPath(import.meta.url)) main();
