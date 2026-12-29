/**
 * Copyright (c) HashiCorp, Inc.
 * SPDX-License-Identifier: MPL-2.0
 */

import { javascript, JsonPatch } from "projen";

/**
 * Files an issue when a scheduled dependency upgrade fails.
 *
 * `releaseFailureIssue` covers only the release workflow, and AlertOpenPrs watches
 * for stale PRs rather than failed jobs, so an upgrade failure is otherwise
 * silent. On a weekly cron each one costs a full week of dependency movement:
 * nothing flagged cdktn-provider-awscc's break on 2026-08-10, or this repo's three
 * consecutive failures that July.
 *
 * Its own job, not a step on `upgrade`: permissions are job-wide, so adding
 * `issues: write` there would hand that scope to the persisted checkout credential
 * while dependency lifecycle scripts and `projen upgrade` run. This job checks
 * nothing out and runs no repository code. GH_REPO is required because of that --
 * with no checkout `gh` has no remote to infer from, and a checkout failure is
 * exactly one of the failures this needs to report.
 *
 * An open `failed-upgrade` issue means "currently broken", which is what makes
 * deduplicating on it safe: a persistent failure comments rather than filing one
 * issue per run, and a success closes the issue out. Dedup alone is a trap --
 * until 2026-12-29 nothing closed these, so the first failure consumed the alert
 * and every later one was silent. acme filed one issue on 2026-11-23 and then
 * failed four more Mondays, the projen 0.105 breakage among them, in silence.
 *
 * The label is created here because repo labels are provisioned out-of-band by
 * cdktn-repository-manager and `gh issue list --label` rejects an unknown one.
 */
export class UpgradeFailureIssue {
  constructor(project: javascript.NodeProject) {
    const workflow = project.tryFindObjectFile(
      ".github/workflows/upgrade-main.yml"
    );

    workflow?.patch(
      JsonPatch.add("/jobs/upgrade_failure_issue", {
        name: "Track upgrade failures",
        needs: "upgrade",
        // always(), or a failed `upgrade` would skip this with it. Success is in
        // scope too -- that is what closes the issue; `cancelled` and `skipped`
        // deliberately are not, since neither says the upgrade is healthy.
        if: "${{ always() && github.event_name == 'schedule' && (needs.upgrade.result == 'failure' || needs.upgrade.result == 'success') }}",
        "runs-on": "ubuntu-latest",
        permissions: { issues: "write" },
        steps: [
          {
            name: "Open, update or close the failure issue",
            env: {
              GH_TOKEN: "${{ secrets.GITHUB_TOKEN }}",
              GH_REPO: "${{ github.repository }}",
              RUN_URL:
                "https://github.com/${{ github.repository }}/actions/runs/${{ github.run_id }}",
              UPGRADE_RESULT: "${{ needs.upgrade.result }}",
            },
            run: [
              "set -euo pipefail",
              // Both tolerate failure, because Actions runs this with `bash -e`
              // and an alert that aborts on a transient API blip is the thing
              // being fixed. Degrade toward over-reporting: an empty `open` files
              // a possibly-duplicate issue, which is noisy but visible, and the
              // create below still fails the job loudly if the label is missing
              // for real.
              "gh label create failed-upgrade --color B60205 --description 'A scheduled dependency upgrade run failed' --force || true",
              "open=$(gh issue list --label failed-upgrade --state open --limit 1 --json number --jq '.[0].number // empty' || true)",
              'if [ "$UPGRADE_RESULT" = "success" ]; then',
              // Nothing to do on the common path: most weeks are green and no
              // issue is open, so this costs one list call.
              '  if [ -n "$open" ]; then',
              '    gh issue close "$open" --comment "Resolved: the scheduled upgrade succeeded. $RUN_URL"',
              "  fi",
              'elif [ -n "$open" ]; then',
              // Comment rather than skip. A five-week-old issue and a five-week-old
              // outage looked identical before; now the issue grows a line a week.
              '  gh issue comment "$open" --body "Failed again: $RUN_URL"',
              "else",
              '  gh issue create --label failed-upgrade --title "Dependency upgrade failed" --body "The scheduled dependency upgrade run failed: $RUN_URL"',
              "fi",
            ].join("\n"),
          },
        ],
      })
    );
  }
}
