# Repository checks before release

During the release freeze, run `npm run release:policy` from a trusted checkout as the intended dispatch operator. Use the pinned Node.js runtime and a GitHub CLI account on github.com with access to read the repository's administrative settings, including ruleset bypass lists. The command takes no arguments. It reads the authenticated account and settings for `iAnonymous3000/qrwarden` using `gh api` GET requests. It changes no settings and requires no additional workflow permissions.

Stop before dispatch if any check fails or evidence is unavailable. Have a repository administrator review the reported settings and rerun the check after any changes.

- Immutable releases must be enabled.
- Effective rules on `main` must prohibit deletion and force pushes, and require up-to-date `validate` and `browser` checks from GitHub Actions (app 15368).
- Pull requests on `main` must require at least one approval, code owner review and dismissal of stale reviews after pushes. The associated repository rulesets must be active, target branches and explicitly show empty bypass lists.
- The `production-release` environment must allow only the `main` branch, forbid administrator bypass and self-review, and name at least one user reviewer with a different account ID from the operator. A team entry alone cannot establish this.

Both hosted release checks use the same effective branch and environment requirements as this command. The authenticated operator also checks repository ruleset sources, bypass lists, immutability and the distinct reviewer account. A successful workflow cannot replace that administrative check.

## Establish independent review

Before enabling required reviews, obtain a second person's consent, verify their identity independently and give them the minimum access needed to review the protected files. GitHub requires [write access for code owners](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-code-owners). Update [CODEOWNERS](../.github/CODEOWNERS) through review so each release-sensitive path has two eligible owners on the same matching line. Review the actual coverage of application code and tests as well. [Authors cannot approve their own pull requests](https://docs.github.com/en/pull-requests/how-tos/review-pull-requests/approving-a-pull-request-with-required-reviews). A sole owner on a matching line can leave no eligible reviewer for their changes.

Rehearse a harmless pull request in each direction. Confirm merging is blocked before approval, pushing dismisses the approval and the other owner can approve again. Check that release dispatch by either maintainer has a willing, distinct reviewer. Stop if one person controls both accounts or their recovery routes.

This is a snapshot of settings. Confirm code owner coverage, individual independence, willingness to review and actual approvals separately. Different account IDs cannot prove separate ownership or consent. Continue with the [release procedure](../RELEASE.md).
