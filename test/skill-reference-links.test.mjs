import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildCodexMarketplaceSnapshot } from "../scripts/lib/distribution/codex-marketplace.mjs";
import { buildClaudeMarketplaceSnapshot } from "../scripts/lib/distribution/claude-marketplace.mjs";
import { followSkillFolders } from "../scripts/lib/distribution/distribution-lifecycle.mjs";
import { artifactCompositionForIdentity } from "../scripts/lib/lode-artifact-composition.mjs";

const pluginRoot = path.resolve(import.meta.dirname, "..");
const skillRoot = path.join(pluginRoot, "skills", "lode-agent-core");
// SKILL.md and every Core reference, so a new reference is link-checked too.
const files = [
  "SKILL.md",
  ...fs
    .readdirSync(path.join(skillRoot, "references"))
    .filter((name) => name.endsWith(".md"))
    .sort()
    .map((name) => `references/${name}`),
];

// This checks inline Markdown links, ATX heading anchors and explicit ids, not
// model behavior or every CommonMark extension. Ignore examples in code fences.
function prose(markdown) {
  let fence = null;
  return markdown
    .split(/\r?\n/)
    .filter((line) => {
      const marker = line.match(/^\s*(`{3,}|~{3,})/);
      if (marker) {
        if (!fence) fence = marker[1];
        else if (marker[1][0] === fence[0] && marker[1].length >= fence.length) fence = null;
        return false;
      }
      return !fence;
    })
    .join("\n");
}

function anchors(markdown) {
  const tags = prose(markdown).replace(/`+[^`\n]*`+/g, "");
  const found = new Set([...tags.matchAll(/<[a-z][^<>]*\sid="([^"]+)"/gi)].map((match) => match[1]));
  for (const line of prose(markdown).split("\n")) {
    const heading = line.match(/^ {0,3}#{1,6}\s+(.+?)(?:\s+#+)?\s*$/);
    if (!heading) continue;
    const base = heading[1]
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, "")
      .replace(/\s/g, "-");
    let candidate = base,
      suffix = 0;
    while (found.has(candidate)) candidate = `${base}-${++suffix}`;
    found.add(candidate);
  }
  return found;
}

function readLinks(file, root) {
  const markdown = prose(fs.readFileSync(file, "utf8")).replace(/`+[^`\n]*`+/g, "");
  const checked = [];
  // Forms this test and the packager do not follow; write an inline link instead.
  const problems = [...markdown.matchAll(/^ {0,3}\[[^\]\n]+\]:\s*\S+|\]\(<[^\n]*|\bhref="(?![a-z][a-z0-9+.-]*:)[^"]*"/gim)].map(
    ([form]) => `Unread link form: ${form}`,
  );
  for (const match of markdown.matchAll(/\[(?:[^\]\n]|\n(?!\s*\n))*\]\(([^\s)]+)\)/g)) {
    const target = match[1];
    if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
    checked.push(target);
    const [relative, fragment] = target.split("#");
    const resolved = relative ? path.resolve(path.dirname(file), decodeURIComponent(relative)) : file;
    const fromRoot = path.relative(root, resolved);
    if (fromRoot.startsWith(`..${path.sep}`) || fromRoot === ".." || path.isAbsolute(fromRoot)) problems.push(`Link escapes root: ${target}`);
    else if (!fs.statSync(resolved, { throwIfNoEntry: false })?.isFile()) problems.push(`Missing link file: ${target}`);
    else if (fragment && !anchors(fs.readFileSync(resolved, "utf8")).has(decodeURIComponent(fragment))) problems.push(`Missing anchor: ${target}`);
  }
  return { checked, problems };
}

function verifyLinks(file, root) {
  const { checked, problems } = readLinks(file, root);
  assert.equal(problems.length, 0, problems.join("\n"));
  return checked;
}

function fixture(t) {
  const parent = fs.realpathSync(process.env.LODE_AGENT_TEST_TMP || process.env.HEAD_AGENT_TEST_TMP || os.tmpdir());
  const root = fs.mkdtempSync(path.join(parent, "lode-skill-links-"));
  t.after(() => {
    assert.equal(path.dirname(root), parent);
    fs.rmSync(root, { recursive: true });
  });
  const source = path.join(root, "SKILL.md"),
    reference = path.join(root, "reference.md");
  fs.writeFileSync(reference, "# Follow-up handoffs\n## Follow-up handoffs\n\n```md\n## Not a heading\n```\n");
  return { root, source, reference };
}

// Every Core reference stays reachable from SKILL.md; which anchors and wording
// route to it are free to change.
function assertReferencesReachable(skillLinks, label) {
  const linked = new Set(skillLinks.map((target) => target.split("#")[0]));
  // Every file in references/, so a new reference must be linked as well.
  const references = fs.readdirSync(path.join(skillRoot, "references")).filter((name) => name.endsWith(".md"));
  assert.ok(references.length > 0);
  for (const name of references) assert(linked.has(`references/${name}`), `${label}: unreachable Core reference references/${name}`);
}

// Every Markdown file of one package, and every dead link in it at once.
function packageLinks(packaged) {
  const names = fs
    .readdirSync(packaged, { recursive: true })
    .map((name) => name.replaceAll("\\", "/"))
    .filter((name) => name.endsWith(".md"))
    .sort();
  const links = names.map((name) => ({ name, ...readLinks(path.join(packaged, name), packaged) }));
  return { links, dead: links.flatMap(({ name, problems }) => problems.map((problem) => `${name}: ${problem}`)) };
}

test("Lode Skills and all Core references route to existing files and anchors", () => {
  const checked = files.map((relative) => verifyLinks(path.join(skillRoot, relative), pluginRoot));
  assertReferencesReachable(checked[0], "source");
  verifyLinks(path.join(pluginRoot, "skills/lode-conversation/SKILL.md"), pluginRoot);
  const onboarding = verifyLinks(path.join(pluginRoot, "skills/lode-agent-onboarding/SKILL.md"), pluginRoot);
  // Routes between Skills: Core sends user-facing explanation to the Conversation
  // Skill, and Onboarding sends ordinary adoption back to the Core Skill.
  assert(
    checked[0].some((target) => target.split("#")[0] === "../lode-conversation/SKILL.md"),
    "Core Skill routes to the Conversation Skill",
  );
  assert(
    onboarding.some((target) => target.split("#")[0] === "../lode-agent-core/SKILL.md"),
    "Onboarding Skill routes to the Core Skill",
  );
  for (const name of ["lode-agent-core", "lode-agent-onboarding", "lode-conversation"]) {
    const source = fs.readFileSync(path.join(pluginRoot, "skills", name, "SKILL.md"), "utf8");
    // Wording pinned: Hosts register the Skill from the frontmatter `name` field.
    assert.match(source, new RegExp(`^---\\r?\\nname: ${name}\\r?\\n`));
  }
});

// The compatibility package renames the Skill folders, so its documents are the
// ones that can point at a folder the package does not have.
for (const [client, build] of [
  ["codex", buildCodexMarketplaceSnapshot],
  ["claude", buildClaudeMarketplaceSnapshot],
]) {
  for (const identity of ["lode", "head"]) {
    test(`the ${client} package of ${identity}-agent-core has no dead link in any Markdown file`, (t) => {
      const { root } = fixture(t);
      const composition = artifactCompositionForIdentity(identity);
      const outputRoot = path.join(root, client);
      const built = build({ sourceRoot: pluginRoot, outputRoot, name: composition.marketplaceName });
      const packaged = path.join(outputRoot, "plugins", built.pluginName);
      const { links, dead } = packageLinks(packaged);
      assert.deepEqual(dead, []);

      const targets = (name) => links.find((entry) => entry.name === name)?.checked ?? [];
      const skill = composition.skills.core;
      assertReferencesReachable(targets(`skills/${skill}/SKILL.md`), `${client} ${identity}`);
      // Documents do link into the Skills; without such a link this test shows nothing.
      const intoSkills = links.filter(({ name }) => name.startsWith("docs/")).flatMap(({ checked }) => checked.filter((target) => target.includes("/skills/")));
      assert.ok(intoSkills.length > 0);
      for (const target of intoSkills)
        assert.ok(
          Object.values(composition.skills).some((name) => target.includes(`/skills/${name}/`)),
          target,
        );
    });
  }
}

test("the packager follows a renamed Skill folder in a link and leaves code fences, other links and wording alone", () => {
  const folders = new Map([["lode-agent-core", "head-agent-core"]]);
  const link = "[one](../skills/lode-agent-core/SKILL.md#a)";
  const followed = "[one](../skills/head-agent-core/SKILL.md#a)";
  const follow = (lines, ending = "\n") => followSkillFolders(lines.join(ending), folders).split(ending);
  assert.deepEqual(follow([link, "skills/lode-agent-core/", "[two](skills/other/SKILL.md)"]), [
    followed,
    "skills/lode-agent-core/",
    "[two](skills/other/SKILL.md)",
  ]);
  assert.deepEqual(follow(["```code``` on one line", link]), ["```code``` on one line", followed]);
  for (const ending of ["\n", "\r\n"]) {
    // A shorter or other marker, or one with an info string, does not close a fence.
    for (const [open, inner, close] of [
      ["```md", "~~~", "```"],
      ["````", "```", "````"],
      ["~~~", "~~~md", "~~~~"],
    ]) {
      assert.deepEqual(follow([link, open, link, inner, link, close, link], ending), [followed, open, link, inner, link, close, followed]);
    }
  }
});

test("link checker accepts local, same-page and duplicate-heading fragments", (t) => {
  const { root, source } = fixture(t);
  fs.writeFileSync(source, "# Local\n[one](reference.md#follow-up-handoffs)\n[two](reference.md#follow-up-handoffs-1)\n[local](#local)\n");
  assert.equal(verifyLinks(source, root).length, 3);
});

test("a missing target path fails even when the link looks plausible", (t) => {
  const { root, source } = fixture(t);
  fs.writeFileSync(source, "[handoff](missing-reference.md#follow-up-handoffs)\n");
  assert.throws(() => verifyLinks(source, root), /Missing link file/);
});

test("wrong fragments and fenced example headings do not pass as real anchors", (t) => {
  const { root, source } = fixture(t);
  for (const fragment of ["follow-up-handoff", "not-a-heading"]) {
    fs.writeFileSync(source, `[handoff](reference.md#${fragment})\n`);
    assert.throws(() => verifyLinks(source, root), /Missing anchor/);
  }
});

test("an id counts only inside a real tag, and a link text may run over a line break", (t) => {
  const { root, source, reference } = fixture(t);
  fs.appendFileSync(reference, '\n<a id="real"></a>\n`<a id="quoted">`\n<a data-id="other"></a>\n');
  fs.writeFileSync(source, "[one\ntwo](reference.md#real)\n");
  assert.deepEqual(verifyLinks(source, root), ["reference.md#real"]);
  for (const fragment of ["quoted", "other"]) {
    fs.writeFileSync(source, `[one\ntwo](reference.md#${fragment})\n`);
    assert.throws(() => verifyLinks(source, root), /Missing anchor/);
  }
});

test("a link form that the packager does not follow fails", (t) => {
  const { root, source } = fixture(t);
  for (const form of ["[one]: reference.md", "[one](<reference.md>)", '<a href="reference.md">one</a>']) {
    fs.writeFileSync(source, `${form}\n`);
    assert.throws(() => verifyLinks(source, root), /Unread link form/);
  }
  fs.writeFileSync(source, '<a href="https://example.com/">one</a>\n');
  assert.deepEqual(verifyLinks(source, root), []);
});

test("directories and escaping paths are not valid reference files", (t) => {
  const { root, source } = fixture(t);
  fs.mkdirSync(path.join(root, "directory.md"));
  fs.writeFileSync(source, "[bad](directory.md)\n");
  assert.throws(() => verifyLinks(source, root), /Missing link file/);
  fs.writeFileSync(source, "[bad](../outside.md)\n");
  assert.throws(() => verifyLinks(source, root), /Link escapes root/);
});
