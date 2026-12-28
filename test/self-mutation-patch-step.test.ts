/**
 * Copyright (c) HashiCorp, Inc.
 * SPDX-License-Identifier: MPL-2.0
 */

import { hardenSelfMutationWorkflow } from "../src/self-mutation-patch-step";

const TOKEN = "${{ steps.generate_token.outputs.token }}";

/**
 * projen's layout as of the version this package is pinned to: since 0.104.29
 * (projen#5065) the job lives in its own `self-mutation` workflow, found through
 * the `GitHub` component. The shapes below are what the asserts are checking
 * for; drift in any of them is what took datadog and the template sync down on
 * 2026-12-09, when that move landed in a patch release.
 */
function projenSteps(): any[] {
  return [
    { name: "Download patch", with: { path: "${{ runner.temp }}" } },
    ...setupSteps(),
    { name: "Checkout", with: { token: TOKEN, ref: "sha" } },
    { name: "Apply patch", run: "git apply ${{ runner.temp }}/repo.patch" },
    { name: "Set git identity", run: "git config" },
    {
      name: "Push changes",
      run: "git add .\ngit push origin",
      env: { A: "b" },
    },
  ];
}

function setupSteps(): any[] {
  return [
    {
      name: "Generate token",
      uses: "actions/create-github-app-token@v3",
      with: { "app-id": "id" },
    },
  ];
}

function fakeGithub(steps = projenSteps(), setup = setupSteps()) {
  const jobs: Record<string, any> = {
    "self-mutation": { permissions: { actions: "read" }, steps },
  };
  const workflow = {
    projenCredentials: { setupSteps: setup },
    getJob: (id: string) => jobs[id],
    updateJob: (id: string, job: any) => {
      jobs[id] = job;
    },
  };
  return {
    jobs,
    tryFindWorkflow: (name: string) =>
      name === "self-mutation" ? workflow : undefined,
  };
}

/** projen's steps with one of them changed. */
function withStep(name: string, change: object) {
  return projenSteps().map((s) => (s.name === name ? { ...s, ...change } : s));
}

test("without a script the patch is applied by git itself", () => {
  const gh = fakeGithub();

  hardenSelfMutationWorkflow(gh);

  const steps = gh.jobs["self-mutation"].steps;
  expect(steps.map((s: any) => s.name)).toEqual([
    "Download patch",
    "Checkout",
    "Apply patch",
    "Set git identity",
    "Generate token",
    "Push changes",
  ]);
  expect(steps[2].run).toMatch(/^git apply /);
});

test("every credential setup step moves behind the apply, in order", () => {
  // projen 0.105 adds a check step ahead of the token step.
  const setup = [{ name: "Check GitHub App credentials" }, ...setupSteps()];
  const steps = projenSteps();
  steps.splice(1, 1, ...setup);
  const gh = fakeGithub(steps, setup);

  hardenSelfMutationWorkflow(gh);

  expect(
    gh.jobs["self-mutation"].steps.slice(-3).map((s: any) => s.name)
  ).toEqual(["Check GitHub App credentials", "Generate token", "Push changes"]);
});

test("a personal access token is only handed to the push", () => {
  const steps = withStep("Checkout", { with: { token: "PAT" } }).filter(
    (s) => s.name !== "Generate token"
  );
  const gh = fakeGithub(steps, []);

  hardenSelfMutationWorkflow(gh);

  const holders = gh.jobs["self-mutation"].steps.filter((s: any) =>
    JSON.stringify(s).includes("PAT")
  );
  expect(holders.map((s: any) => s.name)).toEqual(["Push changes"]);
});

test("a missing self-mutation workflow fails the synth loudly", () => {
  // projen <=0.104.28 had the job inline in build.yml, with no workflow of its
  // own; a future projen moving it again would look the same from here.
  expect(() =>
    hardenSelfMutationWorkflow({ tryFindWorkflow: () => undefined })
  ).toThrow("self-mutation workflow not found");
  expect(() => hardenSelfMutationWorkflow(undefined)).toThrow(
    "self-mutation workflow not found"
  );
});

test("a renamed self-mutation job fails the synth loudly", () => {
  const gh = fakeGithub();
  delete gh.jobs["self-mutation"];

  expect(() => hardenSelfMutationWorkflow(gh)).toThrow(
    "self-mutation job not found in the self-mutation workflow"
  );
});

test.each([
  "Download patch",
  "Checkout",
  "Apply patch",
  "Set git identity",
  "Push changes",
])("a renamed %s step fails the synth loudly", (name) => {
  const gh = fakeGithub(withStep(name, { name: "Something else" }));

  expect(() => hardenSelfMutationWorkflow(gh)).toThrow(
    `${name} step not found in self-mutation job`
  );
});

test("a step we have never looked at fails the synth loudly", () => {
  const gh = fakeGithub([...projenSteps(), { name: "New", run: "./x.sh" }]);

  expect(() => hardenSelfMutationWorkflow(gh)).toThrow(
    "Unexpected steps in self-mutation job"
  );
});

test.each([
  [
    "Apply patch",
    { run: "git am ${{ runner.temp }}/repo.patch" },
    "no longer runs git apply",
  ],
  ["Download patch", { with: { path: "." } }, "no longer runs git apply"],
  ["Checkout", { with: { ref: "sha" } }, "no longer carries the push token"],
  ["Push changes", { run: "./push.sh" }, "no longer runs a single git push"],
])("a changed %s step fails the synth loudly", (name, change, message) => {
  const gh = fakeGithub(withStep(name, change));

  expect(() => hardenSelfMutationWorkflow(gh)).toThrow(message);
});
