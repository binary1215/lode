import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const root = path.resolve(import.meta.dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

// Version headings are "## <version> …"; other level-two headings are prose.
function versionEntries(text) {
  const entries = [];
  let current = null;
  for (const line of text.split(/\r?\n/u)) {
    if (line.startsWith("## ")) {
      const version = /^## (\d+\.\d+\.\d+\S*)/u.exec(line)?.[1];
      current = version ? { version, bullets: 0 } : null;
      if (current) entries.push(current);
    } else if (current && line.startsWith("- ")) current.bullets += 1;
  }
  return entries;
}

// The first difference, in words, or null. Wording is not compared.
function difference(english, korean, packageVersion) {
  const [en, ko] = [versionEntries(english), versionEntries(korean)];
  if (!en.length) return "CHANGELOG.md has no version heading";
  for (let index = 0; index < Math.max(en.length, ko.length); index += 1) {
    const [left, right] = [en[index], ko[index]];
    if (left?.version !== right?.version)
      return `version heading ${index + 1}: CHANGELOG.md has ${left?.version ?? "none"}, CHANGELOG.ko.md has ${right?.version ?? "none"}`;
    if (left.bullets !== right.bullets) return `${left.version}: CHANGELOG.md has ${left.bullets} top-level bullets, CHANGELOG.ko.md has ${right.bullets}`;
  }
  return en[0].version === packageVersion ? null : `package.json is ${packageVersion}, the newest changelog entry is ${en[0].version}`;
}

test("the two changelogs list the same versions with the same number of entries, newest first", () => {
  assert.equal(difference(read("CHANGELOG.md"), read("CHANGELOG.ko.md"), JSON.parse(read("package.json")).version), null);
});

test("each kind of changelog drift is reported", () => {
  const english = "# Changelog\n\n## Policy\n\n- not an entry\n\n## 1.1.0-beta.2 — new\n\n- a\n  - nested\n- b\n\n## 1.1.0-beta.1\n\n- c\n";
  const korean = english.replace("Policy", "정책").replace("- not an entry\n", "").replace("new", "새 버전");
  assert.equal(difference(english, korean, "1.1.0-beta.2"), null);
  assert.equal(difference(english.replaceAll("\n", "\r\n"), korean, "1.1.0-beta.2"), null);
  assert.match(difference(english, korean.replace("- b\n", ""), "1.1.0-beta.2"), /^1\.1\.0-beta\.2: .* 2 .* 1$/u);
  assert.match(difference(english, korean.replace(/## 1\.1\.0-beta\.1[^]*/u, ""), "1.1.0-beta.2"), /heading 2: .* 1\.1\.0-beta\.1, .* none$/u);
  assert.match(difference(english.replace("beta.1\n", "beta.0\n"), korean, "1.1.0-beta.2"), /heading 2/u);
  assert.match(difference(english, korean, "1.1.0-beta.3"), /^package\.json is 1\.1\.0-beta\.3/u);
  assert.match(difference("# Changelog\n", "# Changelog\n", "1.1.0-beta.2"), /no version heading/u);
});
