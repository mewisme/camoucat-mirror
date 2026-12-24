# camoufox-mirror

Backup of the release assets of [daijro/camoucat](https://github.com/daijro/camoucat/releases) (Camoufox), releases and prereleases, from the first 152 build (July 2026) on.

Tags, asset names and file contents are the same as upstream, so a download URL only changes its `owner/repo`. Every file is checked against the size and SHA-256 that upstream publishes before it is uploaded.

Later upstream changes of a release (prerelease or release, title, notes, new files) are synced; the release just synced is marked Latest unless it is a prerelease, which GitHub does not allow. Nothing is ever deleted: a release or file that upstream removes or replaces keeps its mirrored copy.

`sync.mjs` runs every three hours (`.github/workflows/sync.yml`). By hand:

```sh
GH_TOKEN=$(gh auth token) node sync.mjs --dry-run
gh workflow run sync.yml
```

This project is not affiliated with Camoufox. The browser is distributed by its authors under MPL-2.0; bundled third-party files keep their own licenses. A rights holder who wants something removed can open an issue.
