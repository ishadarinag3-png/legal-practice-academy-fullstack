# content-source/ — the locked chapter sources (NOT public)

This folder holds byte-identical copies of the two files that used to be
served publicly:

- `phase03-content.js` — chapters 21–30 (was
  `civil-practice/phase-03/phase03-content.js`)
- `phase04-content.js` — chapters 31–40 (was
  `civil-practice/phase-04/phase04-content.js`)

They are the input to `scripts/import-content.mjs`, which moves the 20
chapter articles into the `chapters` database table with SHA-256
verification. They are also the reference that
`scripts/compare-content.mjs` checks the live API against.

**These files must NEVER be deployed.** `.vercelignore` excludes this
whole folder, and `vercel.json` deploys only the `bom1` region. If these
files were ever served publicly again, anyone could open them directly
and the paywall would be fake — that is exactly the hole Phase 2 closes.

Other files that appear here:

- `phase03-front-matter.html` — the phase-3 front-matter block (title
  pages, chapter navigator, illustrations), preserved byte-identical by
  the import script. It is NOT public and NOT in the chapters table: it
  is the phase's front matter, not a chapter, and serving it to unlocked
  users needs a phase-level content endpoint (a Phase 3/4 decision — see
  `docs/CONTRACT-NOTES.md`, item D-1). It is kept here so it is not lost.
- `import-report.json` is NOT here — it lives in `docs/`.
