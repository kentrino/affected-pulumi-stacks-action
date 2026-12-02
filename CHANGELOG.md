# Changelog

## 0.1.0 (2026-12-02)


### Features

* add a working-directory input and fall back when it is not the repository root ([daa966d](https://github.com/kentrino/affected-pulumi-stacks-action/commit/daa966d799af299ea39800efd51b70f1043dcd94))
* add an ignore input to skip directories during stack discovery ([6923076](https://github.com/kentrino/affected-pulumi-stacks-action/commit/6923076ac7e756bb96397cb7ed1c7bb1051aa7ab))
* compute a diff for merge_group events ([0f8236e](https://github.com/kentrino/affected-pulumi-stacks-action/commit/0f8236eae3c83967b8d62efc0df9882757342b78))
* implement Git diff resolution and affected stack evaluation ([ccafbe6](https://github.com/kentrino/affected-pulumi-stacks-action/commit/ccafbe686bf9910dd799dea014dea7d647a2d54a))
* implement Pulumi stack discovery and glob filtering ([04d51b7](https://github.com/kentrino/affected-pulumi-stacks-action/commit/04d51b74f9f440a80e748dbad3760831f56e1aca))
* log diff summary, fallback ::notice::, and ::error:: annotations ([e60ef87](https://github.com/kentrino/affected-pulumi-stacks-action/commit/e60ef87562613d5f9bc21b1a9721e2afd80d49db))
* support Pulumi stackConfigDir and document limitations in README ([01b1ba8](https://github.com/kentrino/affected-pulumi-stacks-action/commit/01b1ba88284d3a46cf4a1b9f8ecd09e5a102d59a))
* wire up GitHub Action entrypoint, action.yml, and distribution bundle ([3915e34](https://github.com/kentrino/affected-pulumi-stacks-action/commit/3915e343632889b825acdd2795cee0f7f7e0b407))


### Bug Fixes

* disable git rename detection so source projects are marked affected ([24686b6](https://github.com/kentrino/affected-pulumi-stacks-action/commit/24686b6b7fe6e3583dd8bd36531f9ef77819a2ee))
* fall back to all stacks on pull_request_target events ([d049783](https://github.com/kentrino/affected-pulumi-stacks-action/commit/d049783a61b07b10d4c4db89f906be67f6903af3))
* raise the git output buffer so very large diffs do not force a fallback ([422587c](https://github.com/kentrino/affected-pulumi-stacks-action/commit/422587caf205982b249440ab9d3a0230e9a141f4))
* report failures once as an ::error:: annotation ([b7d7589](https://github.com/kentrino/affected-pulumi-stacks-action/commit/b7d75894d8c1008fe0f11b7f4dd49addf3057a0f))
* use merge-base diff for pull_request and explicit base ([57fc373](https://github.com/kentrino/affected-pulumi-stacks-action/commit/57fc373c79a0b8561dbc33377a24df6dcf7b515d))
* warn when stackConfigDir is unusable and tighten the outside-repo check ([dfbed2e](https://github.com/kentrino/affected-pulumi-stacks-action/commit/dfbed2e7ec9dd240075c9bc744ce52492323df26))


### Performance

* compile each glob pattern once ([ec02a3b](https://github.com/kentrino/affected-pulumi-stacks-action/commit/ec02a3b6761159660a26b8daff6ff5d554ee2b29))


### Refactoring

* share path helpers and stop rewriting backslashes in git paths ([3845002](https://github.com/kentrino/affected-pulumi-stacks-action/commit/3845002b46d572ba951b85a29a09ef7b21a02379))


### Documentation

* add README with affected Pulumi stacks action usage ([c4629d7](https://github.com/kentrino/affected-pulumi-stacks-action/commit/c4629d716014b599cfa8bfe414ffb79502272784))
* describe diff modes, pull_request_target fallback, and merge-base behavior ([a4e5c21](https://github.com/kentrino/affected-pulumi-stacks-action/commit/a4e5c211c32a27b342bef6484f3cfea636d2187b))
* document the supported glob syntax and negation-only lists ([3e994db](https://github.com/kentrino/affected-pulumi-stacks-action/commit/3e994db404ef3d16c9cca2454fc023dfe2a1d6ff))
* **issues:** define project setup and CI requirements ([a89d102](https://github.com/kentrino/affected-pulumi-stacks-action/commit/a89d102624c2d3eeb78503f618dea2002a7814d2))


### Tests

* share temp-repo and git helpers across test files ([b8c7944](https://github.com/kentrino/affected-pulumi-stacks-action/commit/b8c79446628ea5963a437f8f7ebd62bd5c4a4864))


### CI/CD

* add release-please workflow and configuration ([4c62469](https://github.com/kentrino/affected-pulumi-stacks-action/commit/4c62469fae6f6b15fa69292828dde406f39a7bf9))


### Miscellaneous

* add Marketplace branding to action.yml ([9545240](https://github.com/kentrino/affected-pulumi-stacks-action/commit/954524046ad25d09aa36b7bba947d0d1b4458207))
* add MIT LICENSE file ([15a5b4c](https://github.com/kentrino/affected-pulumi-stacks-action/commit/15a5b4c9d0d51137f371fc8abeb5a73c10f2f83f))
* build dist before tests in ready script and check untracked dist files in CI ([92fef1b](https://github.com/kentrino/affected-pulumi-stacks-action/commit/92fef1b76416dc946ac43b9ac851dd5538db15fe))
* configure pre-major versioning for initial 0.1.0 release ([ae42294](https://github.com/kentrino/affected-pulumi-stacks-action/commit/ae422947cbcc1e3f16b3d4a3736947135b79be2f))
* migrate tooling and bundle to Vite+ (vp) without minification ([3cccef4](https://github.com/kentrino/affected-pulumi-stacks-action/commit/3cccef4f6330d07ef1d1a0156f3ff98e738c7571))
* set up TypeScript project tooling, bundler, and CI ([78dc579](https://github.com/kentrino/affected-pulumi-stacks-action/commit/78dc57945bd4f3047897fbc650bbb1010dd57f92))
