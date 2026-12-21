/**
 * Copyright (c) HashiCorp, Inc.
 * SPDX-License-Identifier: MPL-2.0
 */

import { replaceApplySelfMutationPatchStep } from "../src/self-mutation-patch-step";

const RUN =
  'node ./scripts/apply-self-mutation-patch.js "${{ runner.temp }}/repo.patch"';

/**
 * projen's layout as of the version this package is pinned to: since 0.104.29
 * (projen#5065) the job lives in its own `self-mutation` workflow, found through
 * the `GitHub` component. The shapes below are what the asserts are checking
 * for; drift in any of them is what took datadog and the template sync down on
 * 2026-12-09, when that move landed in a patch release.
 */
function github(workflows: Record<string, any>) {
  return {
    tryFindWorkflow(name: string) {
      return workflows[name];
    },
  };
}

function workflowWithJobs(jobs: Record<string, any>) {
  // projen's `get jobs()` returns a shallow copy, which is why mutating a step
  // in place lands at synth. Model that, not a plain property.
  return {
    get jobs() {
      return { ...jobs };
    },
  };
}

function selfMutationGithub(steps: any[] = [defaultApplyPatchStep()]) {
  return github({
    "self-mutation": workflowWithJobs({ "self-mutation": { steps } }),
  });
}

function defaultApplyPatchStep() {
  return {
    name: "Apply patch",
    run: "git apply ${{ runner.temp }}/repo.patch",
  };
}

test("the Apply patch step is rewritten in place", () => {
  const gh = selfMutationGithub();

  replaceApplySelfMutationPatchStep(gh, RUN);

  expect(
    gh.tryFindWorkflow("self-mutation").jobs["self-mutation"].steps[0].run
  ).toBe(RUN);
});

test("a missing self-mutation workflow fails the synth loudly", () => {
  // projen <=0.104.28 had the job inline in build.yml, with no workflow of its
  // own; a future projen moving it again would look the same from here.
  const gh = github({
    build: workflowWithJobs({
      "self-mutation": { steps: [defaultApplyPatchStep()] },
    }),
  });

  expect(() => replaceApplySelfMutationPatchStep(gh, RUN)).toThrow(
    "self-mutation workflow not found"
  );
});

test("a project without GitHub fails the synth loudly", () => {
  expect(() => replaceApplySelfMutationPatchStep(undefined, RUN)).toThrow(
    "self-mutation workflow not found"
  );
});

test("a renamed self-mutation job fails the synth loudly", () => {
  const gh = github({
    "self-mutation": workflowWithJobs({
      mutate: { steps: [defaultApplyPatchStep()] },
    }),
  });

  expect(() => replaceApplySelfMutationPatchStep(gh, RUN)).toThrow(
    "self-mutation job not found in the self-mutation workflow"
  );
});

test("a renamed Apply patch step fails the synth loudly", () => {
  const gh = selfMutationGithub([
    { name: "Apply the patch", run: "git apply" },
  ]);

  expect(() => replaceApplySelfMutationPatchStep(gh, RUN)).toThrow(
    "Apply patch step not found in self-mutation job"
  );
});

test("an Apply patch step that stopped running git apply fails the synth loudly", () => {
  const gh = selfMutationGithub([
    { name: "Apply patch", run: "git am ${{ runner.temp }}/repo.patch" },
  ]);

  expect(() => replaceApplySelfMutationPatchStep(gh, RUN)).toThrow(
    "no longer runs git apply"
  );
});

test("a deep-copying jobs getter fails the synth loudly", () => {
  // The asserts above would all pass while the generated workflow silently kept
  // projen's own `git apply` -- the one failure mode they cannot see.
  const steps = [defaultApplyPatchStep()];
  const gh = github({
    "self-mutation": {
      get jobs() {
        return { "self-mutation": { steps: steps.map((s) => ({ ...s })) } };
      },
    },
  });

  expect(() => replaceApplySelfMutationPatchStep(gh, RUN)).toThrow(
    "no longer affects the synthesized workflow"
  );
});
