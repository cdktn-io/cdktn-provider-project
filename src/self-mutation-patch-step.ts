/**
 * Copyright (c) HashiCorp, Inc.
 * SPDX-License-Identifier: MPL-2.0
 */

// eslint-disable-next-line @typescript-eslint/no-require-imports
import assert = require("assert");

/**
 * Point projen's generated self-mutation `Apply patch` step at our own script.
 *
 * projen's step runs a bare `git apply`, which has a hard ~1GiB input limit, and
 * swallows any real failure behind `|| echo "Empty patch. Skipping."` -- so a
 * patch that is merely too large is misreported as empty, and the next step (git
 * commit/push) dies confusingly with "nothing to commit". Ours falls back to a
 * chunked apply and fails the job loudly on a genuine error.
 *
 * Everything here is off projen's public API, so each assumption gets an assert.
 * Those asserts are the only thing between a projen layout change and a
 * fleet-wide synth failure -- projen#5065 moved the whole job out of `build.yml`
 * in a *patch* release -- which is why this is a function with its own test
 * rather than a block inside the constructor.
 *
 * @param workflow projen's build `GithubWorkflow`, typed loosely for that reason.
 */
export function replaceApplySelfMutationPatchStep(
  workflow: any,
  applyPatchRun: string
): void {
  const selfMutationJob = workflow.jobs["self-mutation"];
  assert(
    selfMutationJob,
    "self-mutation job not found in the build workflow, please check if the workaround still works!"
  );
  const selfMutationSteps: any[] = selfMutationJob.steps;
  const applyPatchStep = selfMutationSteps.find(
    (it: any) => it.name === "Apply patch"
  );
  assert(
    applyPatchStep,
    "Apply patch step not found in self-mutation job, please check if the workaround still works!"
  );
  assert(
    typeof applyPatchStep.run === "string" &&
      applyPatchStep.run.includes("git apply") &&
      applyPatchStep.run.includes("${{ runner.temp }}/repo.patch"),
    `Apply patch step no longer runs git apply on \${{ runner.temp }}/repo.patch, please check if the workaround still works! Got: ${JSON.stringify(
      applyPatchStep.run
    )}`
  );

  // `GithubWorkflow.addJob`/`get jobs()` only shallow-copy the top level, so
  // mutating the found step's `.run` in place is picked up at synth -- no
  // addOverride/JsonPatch needed.
  applyPatchStep.run = applyPatchRun;

  // `get jobs()` is documented as returning "a read-only copy"; it happens to be
  // a shallow one today. If a future projen deep-copies or freezes it, the
  // asserts above would still pass while the step silently kept its original
  // `git apply` -- exactly the drift they exist to catch. Re-read through the
  // getter to prove the mutation took.
  assert(
    workflow.jobs["self-mutation"].steps.some(
      (it: any) => it.run === applyPatchRun
    ),
    "Mutating the Apply patch step in place no longer affects the synthesized workflow, please check if the workaround still works!"
  );
}
