# AGENTS.md

**Icy** is a public Hugo theme; `exampleSite/` is its demo and documentation site (English `*.md`, Simplified Chinese `*.zh-cn.md`).

Check every change; the checks explain each failure:

```sh
hugo --minify --panicOnWarning -s exampleSite -d <tmp>   # no --gc
node tools/protect/seal.mjs <tmp> && node tools/protect/verify.mjs <tmp>
node tools/ci/budget.mjs <tmp> && node tools/ci/i18n.mjs
node tools/ci/repo-lint.mjs --site <tmp> && node --test tools/ci/repo-lint.test.mjs tools/protect/protect.test.mjs
npm ci --prefix tools/ci && npm run --prefix tools/ci lint
```

Commit or push only when asked. Every commit an AI agent creates ends with exactly this one trailer and no other attribution:

```
Co-Authored-By: Codex with DeepSeek v4.1 Flash (1M context) <noreply@openai.com>
```
