/**
 * Copyright (c) HashiCorp, Inc.
 * SPDX-License-Identifier: MPL-2.0
 */

// eslint-disable-next-line @typescript-eslint/no-require-imports
import assert = require("assert");
import { github, javascript } from "projen";

const JOB_ID = "pr";

/**
 * Credentials for the job that opens the dependency upgrade PR.
 *
 * Without explicit permissions the token gets everything the App installation
 * has, which includes administering the repository and writing its secrets. These
 * are what `create-pull-request` needs; `workflows` because upgrading this
 * template regenerates workflow files, which GitHub refuses to accept from an App
 * without it.
 *
 * Pass this to the upgrade workflow only, not as the project's credentials:
 * self-mutation would inherit `pull-requests: write`, which it has no use for.
 */
export function upgradePrCredentials(): github.GithubCredentials {
  const { WRITE } = github.workflows.AppPermission;
  return github.GithubCredentials.fromApp({
    permissions: { contents: WRITE, pullRequests: WRITE, workflows: WRITE },
  });
}

/**
 * Stop the upgrade PR job's checkout from leaving its token in the git config
 * while the downloaded patch is applied.
 *
 * `create-pull-request` does not need it: it configures git auth itself, from its
 * own `token` input. projen has no option for this, so it depends on the steps
 * projen generates, and each assumption gets an assert.
 */
export function hardenUpgradePrJob(project: javascript.NodeProject): void {
  // Deprecated providers have no upgrade workflow.
  if (!project.upgradeWorkflow) return;

  const { workflows } = project.upgradeWorkflow;
  assert(
    workflows.length > 0,
    "upgrade task has no workflow, please check if the workaround still works!"
  );
  for (const workflow of workflows) {
    const job = workflow.getJob(JOB_ID) as github.workflows.Job | undefined;
    assert(
      job,
      `${JOB_ID} job not found in the ${workflow.name} workflow, please check if the workaround still works!`
    );
    const isCheckout = (step: github.workflows.JobStep) =>
      step.uses?.startsWith("actions/checkout") ?? false;
    assert(
      job.steps.filter(isCheckout).length === 1,
      `Expected exactly one checkout in the ${JOB_ID} job of the ${workflow.name} workflow, please check if the workaround still works!`
    );
    workflow.updateJob(JOB_ID, {
      ...job,
      steps: job.steps.map((step) =>
        isCheckout(step)
          ? { ...step, with: { ...step.with, "persist-credentials": false } }
          : step
      ),
    });
  }
}
