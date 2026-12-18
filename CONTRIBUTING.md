# Contributing to Synod

Start with a [bug report or proposal](https://github.com/dhyairya1710/synod/issues/new/choose) if the change affects workflows, storage, permissions or public interfaces. Report vulnerabilities [privately](SECURITY.md).

## Development setup

Clone the default branch. Use Node.js 24, npm, Git, stable Rust with Clippy and an appropriate native linker. For Windows development install the MSVC C++ build tools and Windows SDK.

```sh
git clone https://github.com/dhyairya1710/synod.git
cd synod
npm ci --ignore-scripts
npm run verify
npm run build:embedded
```

Launch the embedded debug build with `.\engine\target\debug\synod.exe ui` on Windows or `./engine/target/debug/synod ui` on Unix. Use a disposable folder when testing `--workspace`. The public Windows preview has a separate [tagged build guide](https://github.com/dhyairya1710/synod/blob/v0.1.0/docs/release/building-and-packaging.md).

## Before submitting

- Include a regression test. For a UI change, exercise keyboard navigation and narrow screens. For a write path, test rejection, interruption and an external edit.
- Keep the browser free of Node and Electron imports. Enforce project access in Rust.
- Run `npm run verify` and mention any checks that could not run. Distinguish local test fixtures from live models.
- Keep machine-specific files, generated assets unrelated to the change, secrets, user databases and bootstrap links out of commits.

The site is static. Open [site/index.html](site/index.html) locally to check the layout. The Pages workflow checks published assets and deploys only the `site` directory from `master`.
