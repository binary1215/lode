function boot() {
  return 9;
}
if (require("node:path").resolve(process.argv[1]) === __filename) boot();
