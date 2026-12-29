"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const root = path.resolve(__dirname, "../..");
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
function anchors(markdown) {
  const used = new Map(),
    result = new Set();
  for (const [, heading] of markdown.matchAll(/^#{1,6}\s+(.+)$/gm)) {
    const base = heading
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, "")
      .trim()
      .replace(/\s/g, "-");
    const count = used.get(base) || 0;
    used.set(base, count + 1);
    result.add(base + (count ? "-" + count : ""));
  }
  return result;
}
async function main() {
  const guides = path.join(root, "vscode/guides");
  const docs = [
    "Readme.md",
    "vscode/README.md",
    ...(await fs.readdir(guides))
      .filter((file) => file.endsWith(".md"))
      .map((file) => "vscode/guides/" + file),
  ];
  const pictures = new Set();
  let links = 0;
  for (const file of docs) {
    const markdown = await fs.readFile(path.join(root, file), "utf8");
    for (const [, href] of markdown.matchAll(/!?\[[^\]]*\]\(([^)]+)\)/g)) {
      if (/^(https?:|mailto:)/.test(href)) continue;
      const [relative, fragment] = href.split("#");
      const target = path.resolve(
        path.dirname(path.join(root, file)),
        decodeURIComponent(relative || path.basename(file)),
      );
      if (file.startsWith("vscode/guides/"))
        assert.ok(
          !path.relative(guides, target).startsWith(".."),
          file + ": guide target is outside bundled offline documentation",
        );
      await fs.access(target).catch(() => {
        throw Error(file + ": missing documentation target " + href);
      });
      links++;
      if (fragment && target.endsWith(".md"))
        assert.ok(
          anchors(await fs.readFile(target, "utf8")).has(
            decodeURIComponent(fragment),
          ),
          file + ": missing heading " + href,
        );
      if (
        target.includes(path.join("images", "workflows")) &&
        target.endsWith(".png")
      ) {
        pictures.add(target);
        if (file.startsWith("vscode/guides/"))
          assert.ok(
            !path
              .relative(path.dirname(path.join(root, file)), target)
              .startsWith(".."),
            file + ": image is outside offline Markdown resource root",
          );
      }
    }
  }
  const images = path.join(root, "vscode/guides/images/workflows");
  const manifest = JSON.parse(
    await fs.readFile(path.join(images, "manifest.json"), "utf8"),
  );
  assert.equal(
    manifest.shots.length,
    30,
    "all workflow captures must be present",
  );
  for (const shot of manifest.shots) {
    const file = path.join(images, shot.file);
    const bytes = await fs.readFile(file);
    assert.equal(
      bytes.subarray(0, 8).toString("hex"),
      "89504e470d0a1a0a",
      shot.file + ": invalid PNG",
    );
    assert.ok(
      bytes.readUInt32BE(16) >= 1200 && bytes.readUInt32BE(20) >= 800,
      shot.file + ": unreadable capture dimensions",
    );
    assert.equal(
      sha(bytes),
      shot.sha256,
      shot.file + ": capture differs from provenance manifest",
    );
    assert.ok(
      pictures.has(file),
      shot.file + ": workflow screenshot is not linked from a guide",
    );
  }
  for (const [file, expected] of Object.entries(manifest.sourceHashes))
    assert.equal(
      sha(await fs.readFile(path.join(root, file))),
      expected,
      file +
        ": workflow screenshots are out of date; run npm run docs:screenshots",
    );
  console.log(
    `Verified ${docs.length} Markdown documents, ${links} local links and ${manifest.shots.length} workflow screenshots with source provenance.`,
  );
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
