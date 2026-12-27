# Repository checks before release

During the release freeze, run `npm run release:policy` from a trusted checkout as the intended dispatch operator. Use the pinned Node.js runtime and a GitHub CLI account on github.com with access to read the repository's administrative settings, including ruleset bypass lists. The command takes no arguments. It reads the authenticated account and settings for `iAnonymous3000/qrwarden` using `gh api` GET requests. It changes no settings and requires no additional workflow permissions.

Stop before dispatch if any check fails or evidence is unavailable. Have a repository administrator review the reported settings and rerun the check after any changes.

- Immutable releases must be enabled.
- Effective rules on `main` must prohibit deletion and force pushes, and require up-to-date `validate` and `browser` checks from GitHub Actions (app 15368).
- Pull requests on `main` must require at least one approval, code owner review and dismissal of stale reviews after pushes. The associated repository rulesets must be active, target branches and explicitly show empty bypass lists.
- The `production-release` environment must allow only the `main` branch, forbid administrator bypass and self-review, and name at least one user reviewer with a different account ID from the operator. A team entry alone cannot establish this.

This is a snapshot of settings. Confirm code owner coverage, individual independence, willingness to review and actual approvals separately. Different account IDs cannot prove separate ownership or consent. Continue with the [release procedure](../RELEASE.md).
