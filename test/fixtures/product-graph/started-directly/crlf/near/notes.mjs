// require.main === module
const text = "require.main === module";
const template = `import.meta.main and process.argv[1] === import.meta.url`;
/* import.meta.main */
export function check() {
  if (require.main === module) return true;
  return process.argv[1] === import.meta.url;
}
if (require.main !== module) check();
if (process.argv[1] !== import.meta.url) check();
if (module === require.main) check();
if (!import.meta.main) check();
