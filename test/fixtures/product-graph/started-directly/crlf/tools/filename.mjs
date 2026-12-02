const isMain = process.argv[1] === import.meta.filename;
function begin() {
  return 8;
}
if (isMain) begin();
