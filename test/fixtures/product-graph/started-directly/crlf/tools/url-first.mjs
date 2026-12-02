import { pathToFileURL } from "node:url";
function go() {
  return 7;
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  go();
}
