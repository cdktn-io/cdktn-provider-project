/**
 * Copyright (c) HashiCorp, Inc.
 * SPDX-License-Identifier: MPL-2.0
 */

import { replaceApplySelfMutationPatchStep } from "../src/self-mutation-patch-step";

const RUN =
  'node ./scripts/apply-self-mutation-patch.js "${{ runner.temp }}/repo.patch"';

/**
 * projen's layout as of the version this package is pinned to. The shapes below
 * are what the asserts are checking for; drift in any of them is what took
 * datadog and the template sync down on 2026-12-09 (projen#5065 moved the whole
 * job into its own workflow in a patch release).
 */
function buildWorkflow(steps: any[] = [defaultApplyPatchStep()]) {
  const jobs: Record<string, any> = { "self-mutation": { steps } };
  // projen's `get jobs()` returns a shallow copy, which is why mutating a step
  // in place lands at synth. Model that, not a plain property.
  return {
    get jobs() {
      return { ...jobs };
    },
  };
}

function defaultApplyPatchStep() {
  return {
    name: "Apply patch",
    run: 'git apply ${{ runner.temp }}/repo.patch || echo "Empty patch. Skipping."',
  };
}

test("the Apply patch step is rewritten in place", () => {
  const workflow = buildWorkflow();

  replaceApplySelfMutationPatchStep(workflow, RUN);

  expect(workflow.jobs["self-mutation"].steps[0].run).toBe(RUN);
});

test("a relocated self-mutation job fails the synth loudly", () => {
  // projen 0.104.29+: the job is no longer a job of the build workflow.
  const workflow = {
    get jobs() {
      return {};
    },
  };

  expect(() => replaceApplySelfMutationPatchStep(workflow, RUN)).toThrow(
    "self-mutation job not found in the build workflow"
  );
});

test("a renamed Apply patch step fails the synth loudly", () => {
  const workflow = buildWorkflow([
    { name: "Apply the patch", run: "git apply" },
  ]);

  expect(() => replaceApplySelfMutationPatchStep(workflow, RUN)).toThrow(
    "Apply patch step not found in self-mutation job"
  );
});

test("an Apply patch step that stopped running git apply fails the synth loudly", () => {
  const workflow = buildWorkflow([
    { name: "Apply patch", run: "git am ${{ runner.temp }}/repo.patch" },
  ]);

  expect(() => replaceApplySelfMutationPatchStep(workflow, RUN)).toThrow(
    "no longer runs git apply"
  );
});

test("a deep-copying jobs getter fails the synth loudly", () => {
  // The asserts above would all pass while the generated workflow silently kept
  // projen's own `git apply` -- the one failure mode they cannot see.
  const steps = [defaultApplyPatchStep()];
  const workflow = {
    get jobs() {
      return { "self-mutation": { steps: steps.map((s) => ({ ...s })) } };
    },
  };

  expect(() => replaceApplySelfMutationPatchStep(workflow, RUN)).toThrow(
    "no longer affects the synthesized workflow"
  );
});
