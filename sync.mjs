// Mirrors the releases of UPSTREAM into MIRROR: same tags, same bytes, asset names under the current "camoucat-" prefix. Safe to run again at any time.
// Needs Node 22+, gh and curl, and GH_TOKEN with contents:write on the mirror.
//   node sync.mjs            mirror everything that is missing
//   node sync.mjs --dry-run  only print what would be done
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";

const UPSTREAM = "daijro/camoucat";
const MIRROR = process.env.GITHUB_REPOSITORY ?? "mewisme/camoucat-mirror";
/** Releases published before this are not mirrored (the first 152 build). */
const SINCE = "2026-07-01";
const dryRun = process.argv.includes("--dry-run");

const gh = (args, input) => execFileSync("gh", ["api", ...args], { input, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
const releases = (repo) => JSON.parse(gh(["--paginate", "--slurp", `repos/${repo}/releases?per_page=100`])).flat();
const send = (method, path, body) => JSON.parse(gh(["-X", method, path, "--input", "-"], JSON.stringify(body)));

/** Release notes carried over without notifying people or cross-linking issues of the original project. */
const notes = (r) =>
  [
    `Mirror of [${UPSTREAM} ${r.tag_name}](${r.html_url}), published upstream ${r.published_at}.`,
    "",
    (r.body ?? "").replace(/(?<![\w`/])@([A-Za-z0-9-]+)/g, "`@$1`").replace(/(?<![\w`/&])#(\d+)\b/g, "`#$1`"),
  ]
    .join("\n")
    .slice(0, 120_000);

const same = (a, b) => a.size === b.size && (!a.digest || !b.digest || a.digest === b.digest);

/** Upstream renamed its files from "camoufox-" to "camoucat-"; the mirror uses one name for every release. */
const mirrorName = (name) => name.replace(/^camoufox-/, "camoucat-");
/** Browser releases are tagged by version; the font bundles are not and never become "Latest". */
const isBrowser = (tag) => /^v\d/.test(tag);
const lines = (text) => (text ?? "").replace(/\r\n/g, "\n").trimEnd();

async function sha256(file) {
  const hash = createHash("sha256");
  await pipeline(createReadStream(file), hash);
  return `sha256:${hash.digest("hex")}`;
}

/** Downloads one upstream asset, checks it against what upstream publishes, uploads it and removes the local copy. */
async function copyAsset(asset, releaseId) {
  const name = mirrorName(asset.name);
  const dir = mkdtempSync(join(tmpdir(), "mirror-"));
  const file = join(dir, "asset");
  const curl = (args, input) => execFileSync("curl", ["-fsSL", "--retry", "5", "--retry-all-errors", "--retry-delay", "10", ...args], { input, stdio: ["pipe", "ignore", "inherit"] });
  try {
    curl(["-o", file, asset.browser_download_url]);
    if (statSync(file).size !== asset.size) throw new Error(`${asset.name}: downloaded size differs from upstream`);
    if (asset.digest && (await sha256(file)) !== asset.digest) throw new Error(`${asset.name}: SHA-256 differs from upstream`);
    // The token goes in on stdin: command lines are printed with the error when curl fails.
    curl(
      ["-X", "POST", "-H", "@-", "-H", "Content-Type: application/octet-stream", "-T", file, `https://uploads.github.com/repos/${MIRROR}/releases/${releaseId}/assets?name=${encodeURIComponent(name)}`],
      `Authorization: Bearer ${process.env.GH_TOKEN}\n`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * "Latest" is the highest browser version published here that is not a prerelease (GitHub does not allow one). Consumers
 * install "Latest", so a late change to an old release must not move it back.
 */
function settleLatest() {
  const newest = releases(MIRROR)
    .filter((r) => !r.draft && !r.prerelease && isBrowser(r.tag_name))
    .sort((a, b) => b.tag_name.localeCompare(a.tag_name, "en", { numeric: true }))[0];
  if (newest) send("PATCH", `repos/${MIRROR}/releases/${newest.id}`, { make_latest: "true" });
}

async function mirror(source, existing) {
  const meta = { name: source.name || source.tag_name, body: notes(source), prerelease: source.prerelease };
  if (dryRun) {
    const missing = source.assets.filter((a) => !existing?.assets.some((b) => b.name === mirrorName(a.name) && same(a, b)));
    if (!existing || existing.draft || missing.length) console.log(`${source.tag_name}: ${missing.length} asset(s) to copy`);
    return;
  }
  const target = existing ?? send("POST", `repos/${MIRROR}/releases`, { tag_name: source.tag_name, draft: true, ...meta });
  const changed = [];
  for (const asset of source.assets) {
    const have = target.assets.find((a) => a.name === mirrorName(asset.name));
    if (have?.state === "uploaded") {
      // A backup keeps the copy it has: a replaced upstream file is reported, never overwritten.
      if (!same(asset, have)) changed.push(asset.name);
      continue;
    }
    if (have) gh(["-X", "DELETE", `repos/${MIRROR}/releases/assets/${have.id}`]); // left over from an interrupted upload
    console.log(`${source.tag_name}: ${asset.name} (${(asset.size / 1e9).toFixed(2)} GB)`);
    await copyAsset(asset, target.id);
  }
  // Published only when complete, so a visible release never lacks a file it had upstream at this time.
  // Later changes upstream (prerelease to release and back, title, notes, added files) are carried over.
  const added = source.assets.some((a) => !target.assets.some((b) => b.name === mirrorName(a.name) && b.state === "uploaded"));
  if (target.draft || added || target.prerelease !== meta.prerelease || target.name !== meta.name || lines(target.body) !== lines(meta.body)) {
    send("PATCH", `repos/${MIRROR}/releases/${target.id}`, { ...meta, draft: false, make_latest: "false" });
    console.log(`${source.tag_name}: synced${meta.prerelease ? " (prerelease)" : ""}`);
    settleLatest();
  }
  if (changed.length) throw new Error(`upstream replaced ${changed.join(", ")}; the mirrored copy was kept`);
}

const mirrored = new Map(releases(MIRROR).map((r) => [r.tag_name, r]));
// Only what upstream has is visited, so a release or file deleted upstream stays in the mirror.
const wanted = releases(UPSTREAM)
  .filter((r) => !r.draft && (r.assets.length > 0 || mirrored.has(r.tag_name)) && r.published_at >= SINCE)
  // Newest first: what consumers install is there soonest.
  .sort((a, b) => b.published_at.localeCompare(a.published_at));

let failed = 0;
for (const release of wanted) {
  try {
    await mirror(release, mirrored.get(release.tag_name));
  } catch (error) {
    failed++;
    console.error(`::error::${release.tag_name}: ${error.message}`);
  }
}
if (!dryRun) settleLatest();
console.log(`${wanted.length} release(s) upstream since ${SINCE}, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
