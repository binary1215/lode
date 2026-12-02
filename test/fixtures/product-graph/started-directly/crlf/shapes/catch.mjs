async function main() {
  return 5;
}
if (import.meta.main) main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
