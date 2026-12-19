/**
 * Copyright (c) HashiCorp, Inc.
 * SPDX-License-Identifier: MPL-2.0
 */

import { javascript } from "projen";
import { JobPermission, JobStep } from "projen/lib/github/workflows-model";
import { generateRandomCron } from "./util/random-cron";

interface ProviderUpgradeOptions {
  checkForUpgradesScriptPath: string;
  workflowRunsOn: string[];
  nodeHeapSize: string;
  /**
   * Node version the job runs on: the project's resolved workflowNodeVersion,
   * NOT minNodeVersion. minNodeVersion is the engines floor published to
   * consumers; this job runs `cdktn get`, a toolchain step bound by the CLI's
   * own engines range.
   *
   * Required (but may be undefined) so the call site must hand it off
   * explicitly; dropping it should fail to compile, not silently fall back.
   */
  nodeVersion: string | undefined;
  /**
   * Script that refreshes audit-flagged transitives in the lockfile. Without
   * it the PR inherits main's lockfile and fails the build's audit gate until
   * the weekly dependency upgrade lands.
   */
  refreshTransitivesScriptPath: string;
}
/**
 * Checks for new versions of the given provider and creates a PR with an upgrade change if there are changes.
 */
export class ProviderUpgrade {
  constructor(
    project: javascript.NodeProject,
    options: ProviderUpgradeOptions
  ) {
    project.addTask("check-if-new-provider-version", {
      exec: `node ./${options.checkForUpgradesScriptPath}`,
    });

    const workflow = project.github?.addWorkflow("provider-upgrade");

    if (!workflow) throw new Error("no workflow defined");

    workflow.on({
      schedule: [
        {
          cron: generateRandomCron({
            project,
            maxHour: 0,
            hourOffset: 3,
          }),
        },
      ], // Run every day sometime between 3 and 4am
      workflowDispatch: {}, // allow manual triggering
    });

    const newerVersionAvailable =
      "${{ steps.check_version.outputs.new_version == 'available' }}";
    const currentVersion = "${{ steps.current_version.outputs.value }}";
    const newVersion = "${{ steps.new_version.outputs.value }}";
    const semanticType = "${{ steps.release.outputs.type }}";

    const steps: JobStep[] = [
      {
        name: "Checkout",
        uses: "actions/checkout",
      },
      {
        name: "Setup Terraform",
        uses: "hashicorp/setup-terraform",
        with: {
          terraform_wrapper: false,
        },
      },
      // This workflow is hand-built, so projen does not inject the "Setup pnpm"
      // step it adds to the workflows it generates itself. Without it the pnpm
      // migration left `pnpm install` below with no pnpm on PATH -- exit 127,
      // every provider, every day. Keep it ahead of setup-node, matching the
      // order projen emits.
      {
        name: "Setup pnpm",
        uses: "pnpm/action-setup",
        with: {
          version: project.package.pnpmVersion,
        },
      },
      {
        name: "Setup Node.js",
        uses: "actions/setup-node",
        with: {
          "node-version": options.nodeVersion,
        },
      },
      {
        name: "Setup Copywrite tool",
        uses: "hashicorp/setup-copywrite",
      },
      { run: "pnpm install --frozen-lockfile" },
      {
        id: "check_version",
        run: "pnpm run check-if-new-provider-version",
      },
      {
        name: "get provider current version",
        if: newerVersionAvailable,
        id: "current_version",
        run: `echo "value=$(jq -r '(.cdktn // .cdktf).provider.version' package.json)" >> $GITHUB_OUTPUT`,
      },
      {
        // Before fetch, so the bindings come from the toolchain the PR ships.
        // Only moves pnpm-lock.yaml, and never fails the job.
        name: "Refresh audit-flagged transitives",
        if: newerVersionAvailable,
        run: `node ./${options.refreshTransitivesScriptPath}`,
      },
      {
        run: "pnpm run fetch",
        if: newerVersionAvailable,
        env: {
          CHECKPOINT_DISABLE: "1",
          GH_TOKEN: "${{ secrets.GITHUB_TOKEN }}",
        },
      },
      {
        // Because pnpm run fetch nukes the contents of /src, we've lost our auto-generated copyright headers
        name: "Add headers using Copywrite tool",
        if: newerVersionAvailable,
        run: "copywrite headers",
      },
      {
        name: "get provider updated version",
        if: newerVersionAvailable,
        id: "new_version",
        run: `echo "value=$(jq -r '. | to_entries[] | .value' src/version.json)" >> $GITHUB_OUTPUT`,
      },
      {
        name: "Determine if this is a minor or patch release",
        if: newerVersionAvailable,
        id: "release",
        env: {
          CURRENT_VERSION: currentVersion,
          NEW_VERSION: newVersion,
        },
        run: [
          `CURRENT_VERSION_MINOR=$(cut -d "." -f 2 <<< "$CURRENT_VERSION")`,
          `NEW_VERSION_MINOR=$(cut -d "." -f 2 <<< "$NEW_VERSION")`,
          `[[ "$CURRENT_VERSION_MINOR" != "$NEW_VERSION_MINOR" ]] && IS_MINOR_RELEASE=true || IS_MINOR_RELEASE=false`,
          `[[ "$IS_MINOR_RELEASE" == "true" ]] && SEMANTIC_TYPE=feat || SEMANTIC_TYPE=fix`,
          `echo "is_minor=$IS_MINOR_RELEASE" >> $GITHUB_OUTPUT`,
          `echo "type=$SEMANTIC_TYPE" >> $GITHUB_OUTPUT`,
        ].join("\n"),
      },
      // submit a PR
      {
        name: "Generate token",
        id: "generate_token",
        uses: "actions/create-github-app-token",
        with: {
          "app-id": "${{ env.PROJEN_APP_ID }}",
          "private-key": "${{ env.PROJEN_APP_PRIVATE_KEY }}",
        },
      },
      {
        name: "Get GitHub App User ID",
        id: "get_user_id",
        run: 'echo "id=$(gh api "/users/${{ steps.generate_token.outputs.app-slug }}[bot]" --jq .id)" >> "$GITHUB_OUTPUT"',
        env: {
          GH_TOKEN: "${{ steps.generate_token.outputs.token }}",
        },
      },
      {
        name: "Create Pull Request",
        if: newerVersionAvailable,
        uses: "peter-evans/create-pull-request",
        with: {
          branch: "auto/provider-upgrade",
          "commit-message": `${semanticType}: upgrade provider from \`${currentVersion}\` to version \`${newVersion}\``,
          title: `${semanticType}: upgrade provider from \`${currentVersion}\` to version \`${newVersion}\``,
          body: `This PR upgrades the underlying Terraform provider to version ${newVersion}`,
          labels: "automerge,auto-approve",
          "delete-branch": true,
          token: "${{ steps.generate_token.outputs.token }}",
          author:
            "${{ steps.generate_token.outputs.app-slug }}[bot] <${{ steps.get_user_id.outputs.id }}+${{ steps.generate_token.outputs.app-slug }}[bot]@users.noreply.github.com>",
          committer:
            "${{ steps.generate_token.outputs.app-slug }}[bot] <${{ steps.get_user_id.outputs.id }}+${{ steps.generate_token.outputs.app-slug }}[bot]@users.noreply.github.com>",
          signoff: true,
        },
      },
    ];

    workflow.addJobs({
      upgrade: {
        runsOn: options.workflowRunsOn,
        env: {
          PROJEN_APP_ID: "${{ secrets.PROJEN_APP_ID }}",
          PROJEN_APP_PRIVATE_KEY: "${{ secrets.PROJEN_APP_PRIVATE_KEY }}",
          NODE_OPTIONS: `--max-old-space-size=${options.nodeHeapSize}`,
        },
        steps,
        permissions: {
          pullRequests: JobPermission.WRITE,
          issues: JobPermission.WRITE,
          contents: JobPermission.WRITE,
          statuses: JobPermission.WRITE,
        },
      },
    });
  }
}
