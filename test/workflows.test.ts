/**
 * Copyright (c) HashiCorp, Inc.
 * SPDX-License-Identifier: MPL-2.0
 */

import { readFileSync } from "fs";
import { join } from "path";
import { validateWorkflow } from "@action-validator/core";
import { GithubWorkflow } from "projen/lib/github";
import { parse as parseYaml } from "yaml";
import { synthSnapshot } from "./util/synth";
import { getProject } from "./util/test-project";

const project = getProject();

describe("GitHub Actions validation", () => {
  const snapshot = synthSnapshot(getProject());

  project.github!.workflows.forEach((workflow: GithubWorkflow) => {
    test(workflow.file!.path, () => {
      const state = validateWorkflow(snapshot[workflow.file!.path]);

      expect(state.errors).toEqual([]);
    });
  });
});

describe("this repo's own upgrade workflow", () => {
  // The notification reached provider repos through src/index.ts, which does not
  // apply to this repo -- so the one repo that ate three consecutive silent weekly
  // failures was the only one that still could not report them. Both now go
  // through UpgradeFailureIssue; this guards against losing it here again.
  const workflow = parseYaml(
    readFileSync(
      join(__dirname, "..", ".github/workflows/upgrade-main.yml"),
      "utf8"
    )
  );

  test("reports a failed upgrade run", () => {
    const job = workflow.jobs.upgrade_failure_issue;

    expect(job).toBeDefined();
    expect(job.needs).toBe("upgrade");
    expect(job.if).toContain("always()");
    expect(job.if).toContain("needs.upgrade.result == 'failure'");
    // No checkout, so `gh` has no remote to infer the repository from.
    expect(job.steps[0].env.GH_REPO).toBe("${{ github.repository }}");
  });

  test("keeps issue-write off the job that runs dependency code", () => {
    // Permissions are job-wide: `issues: write` on `upgrade` would expose that
    // scope to the persisted checkout credential while lifecycle scripts run.
    expect(workflow.jobs.upgrade.permissions.issues).toBeUndefined();
    expect(workflow.jobs.upgrade_failure_issue.permissions).toEqual({
      issues: "write",
    });
  });
});

describe("build and packaging agree on a commit", () => {
  // projen checks `build` out at head.ref but the package-* jobs at head.sha. A
  // branch advancing mid-run then lets build upload an artifact from the newer tip
  // while packaging installs deps and config from the older commit, and the package
  // reports success against that older sha.
  const snapshot = synthSnapshot(getProject());
  const workflow = parseYaml(snapshot[".github/workflows/build.yml"]);
  const SHA = "${{ github.event.pull_request.head.sha }}";

  test("the build job is pinned to the event commit", () => {
    const step = workflow.jobs.build.steps[0];
    // The override is index-based, so assert step 0 really is the checkout -- an
    // inserted step would otherwise silently move the pin onto something else.
    expect(step.uses).toContain("actions/checkout");
    expect(step.with.ref).toBe(SHA);
  });

  test("every package job uses that same commit", () => {
    const packageJobs = Object.keys(workflow.jobs).filter((j) =>
      j.startsWith("package-")
    );
    expect(packageJobs.length).toBeGreaterThan(0);
    for (const name of packageJobs) {
      const checkout = workflow.jobs[name].steps.find((s: { uses?: string }) =>
        (s.uses ?? "").includes("actions/checkout")
      );
      expect(checkout.with.ref).toBe(SHA);
    }
  });

  test("self-mutation is no longer a job of the build workflow", () => {
    expect(workflow.jobs["self-mutation"]).toBeUndefined();
  });
});

describe("self-mutation runs in its own workflow", () => {
  // projen >=0.104.29 (projen#5065) moved the job out of build.yml into a
  // workflow triggered by the build's completion.
  const snapshot = synthSnapshot(getProject());
  const build = parseYaml(snapshot[".github/workflows/build.yml"]);
  const workflow = parseYaml(snapshot[".github/workflows/self-mutation.yml"]);
  const job = workflow.jobs["self-mutation"];
  const steps: { name?: string; uses?: string; run?: string; with?: any }[] =
    job.steps;

  test("it is triggered by the build workflow, by name", () => {
    expect(workflow.on.workflow_run.workflows).toEqual([build.name]);
  });

  test("only a failed build can trigger it, and the build fails on a mutation", () => {
    // The trigger keys on the build's conclusion, so a mutation that stopped
    // failing the build would silently never be pushed back.
    expect(workflow.jobs.check.if).toContain(
      "github.event.workflow_run.conclusion == 'failure'"
    );
    expect(
      build.jobs.build.steps.find(
        (s: { name?: string }) => s.name === "Fail build on mutation"
      )?.run
    ).toContain("exit 1");
  });

  test("forks are not allowed to self-mutate", () => {
    expect(workflow.jobs.check.if).toContain(
      "github.event.workflow_run.head_repository.full_name == github.repository"
    );
    const checkout = steps.find((s) =>
      (s.uses ?? "").includes("actions/checkout")
    )!;
    expect(checkout.with["allow-unsafe-pr-checkout"]).toBeUndefined();
  });

  test("it checks out the commit the build ran on and pushes with a lease", () => {
    const checkout = steps.find((s) =>
      (s.uses ?? "").includes("actions/checkout")
    )!;
    expect(checkout.with.ref).toBe("${{ github.event.workflow_run.head_sha }}");
    const push = steps.find((s) => s.name === "Push changes")!;
    expect(push.run).toContain("--force-with-lease");
  });

  test("the patch is applied by our chunked script, not a bare git apply", () => {
    const apply = steps.find((s) => s.name === "Apply patch")!;
    expect(apply.run).toBe(
      'node ./scripts/apply-self-mutation-patch.js "${{ runner.temp }}/repo.patch"'
    );
  });

  test("the script it runs is generated into the repo", () => {
    expect(snapshot["scripts/apply-self-mutation-patch.js"]).toBeDefined();
  });
});
