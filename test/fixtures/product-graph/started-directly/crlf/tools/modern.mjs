import { shared } from "../lib/extra.mjs";
function start() {
  return shared();
}
if (import.meta.main) start();
