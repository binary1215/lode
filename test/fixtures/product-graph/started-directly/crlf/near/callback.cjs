function cbMain() {
  return 1;
}
setTimeout(() => {
  if (require.main === module) cbMain();
});
setTimeout(() => require.main === module && cbMain());
setTimeout(function () {
  if (process.argv[1] === __filename) cbMain();
});
