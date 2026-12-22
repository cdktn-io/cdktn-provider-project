/**
 * Copyright (c) HashiCorp, Inc.
 * SPDX-License-Identifier: MPL-2.0
 */

// eslint-disable-next-line @typescript-eslint/no-require-imports
import assert = require("assert");

/**
 * The workflow projen >=0.104.29 generates for self-mutation (projen#5065).
 * Before that release the job was inline in `build.yml`.
 */
export const SELF_MUTATION_WORKFLOW_NAME = "self-mutation";

const JOB_ID = "self-mutation";
const PATCH_FILE = "repo.patch";

// Separate directories: the artifact is PR-controlled and may hold any number of
// files, so it must not be able to land on top of the script we trust.
const PATCH_DIR = "${{ runner.temp }}/self-mutation-patch";
const TRUSTED_DIR = "${{ runner.temp }}/self-mutation-trusted";

// All the push needs. `workflows` because a mutation can touch generated
// workflow files, which GitHub refuses to accept from an App without it.
const PUSH_TOKEN_PERMISSIONS = {
  "permission-contents": "write",
  "permission-workflows": "write",
};

export interface HardenSelfMutationWorkflowOptions {
  /**
   * Repo-relative path of a script to apply the patch with, called as
   * `node <script> <patch>`. It is run from the default branch, never from the PR.
   *
   * @default - a plain `git apply`
   */
  readonly applyPatchScript?: string;
}

/**
 * Rework projen's self-mutation job so nothing PR-controlled runs in it, and so
 * the push credential only exists once the PR's content has been dealt with.
 *
 * The job is triggered by `workflow_run`: it runs the default branch's workflow
 * with access to secrets, for a commit nobody has reviewed. The checkout and the
 * patch are therefore data, and must stay data:
 *
 * - The apply script is fetched from the commit the workflow itself came from.
 *   Running the PR checkout's copy would let a PR run code next to the App token.
 * - The checkout uses the read-only job token and does not persist it.
 * - The App token is minted last, scoped to what the push needs, and handed to
 *   the push alone through a credential helper, so it never reaches the disk.
 *
 * The script exists because projen's bare `git apply` has a hard ~1GiB input
 * limit, so a large enough patch (a birth commit with tens of thousands of docs
 * files) cannot be applied at all. Ours falls back to a chunked apply.
 *
 * This depends on the exact steps projen generates, so each assumption gets an
 * assert. Those asserts are what stands between a projen layout change and a
 * silently unhardened workflow -- projen#5065 moved the whole job out of
 * `build.yml` in a *patch* release -- which is why this is a function with its
 * own test rather than a block inside the constructor.
 *
 * @param github the project's `GitHub` component, typed loosely because the job's
 * steps are not public API.
 */
export function hardenSelfMutationWorkflow(
  github: any,
  options: HardenSelfMutationWorkflowOptions = {}
): void {
  const workflow = github?.tryFindWorkflow(SELF_MUTATION_WORKFLOW_NAME);
  assert(
    workflow,
    `${SELF_MUTATION_WORKFLOW_NAME} workflow not found, please check if the workaround still works!`
  );
  const job = workflow.getJob(JOB_ID);
  assert(
    job,
    `${JOB_ID} job not found in the ${SELF_MUTATION_WORKFLOW_NAME} workflow, please check if the workaround still works!`
  );

  const remaining: any[] = [...job.steps];
  const take = (name: string) => {
    const index = remaining.findIndex((it) => it.name === name);
    assert(
      index >= 0,
      `${name} step not found in ${JOB_ID} job, please check if the workaround still works!`
    );
    return remaining.splice(index, 1)[0];
  };
  const download = take("Download patch");
  const checkout = take("Checkout");
  const apply = take("Apply patch");
  const identity = take("Set git identity");
  const push = take("Push changes");

  // Whatever is left has to be the credential setup, which moves behind the
  // apply. Anything else would be a step we have never looked at.
  const setupNames = workflow.projenCredentials.setupSteps.map(
    (it: any) => it.name
  );
  const unknown = remaining.filter((it) => !setupNames.includes(it.name));
  assert(
    unknown.length === 0 && remaining.length === setupNames.length,
    `Unexpected steps in ${JOB_ID} job, please check if the workaround still works! Got: ${JSON.stringify(
      remaining.map((it) => it.name)
    )}, expected the credential setup: ${JSON.stringify(setupNames)}`
  );
  assert(
    apply.run === `git apply \${{ runner.temp }}/${PATCH_FILE}` &&
      download.with?.path === "${{ runner.temp }}",
    `Apply patch step no longer runs git apply on \${{ runner.temp }}/${PATCH_FILE}, please check if the workaround still works! Got: ${JSON.stringify(
      apply.run
    )}`
  );
  const tokenRef = checkout.with?.token;
  assert(
    tokenRef,
    "Checkout step no longer carries the push token, please check if the workaround still works!"
  );
  assert(
    push.run?.split("git push ").length === 2,
    `Push changes step no longer runs a single git push, please check if the workaround still works! Got: ${JSON.stringify(
      push.run
    )}`
  );

  const { token: _token, ...checkoutWith } = checkout.with;
  const script = options.applyPatchScript;
  const trustedScript = `${TRUSTED_DIR}/apply-patch.js`;

  workflow.updateJob(JOB_ID, {
    ...job,
    permissions: { ...job.permissions, contents: "read" },
    steps: [
      { ...download, with: { ...download.with, path: PATCH_DIR } },
      {
        ...checkout,
        with: { ...checkoutWith, "persist-credentials": false },
      },
      ...(script
        ? [
            {
              // GITHUB_WORKFLOW_SHA is the default-branch commit this workflow
              // file was read from, so the script is exactly as trusted as it is.
              name: "Fetch trusted patch script",
              env: {
                GH_TOKEN: "${{ github.token }}",
                TRUSTED_DIR,
              },
              run: [
                'mkdir -p "$TRUSTED_DIR"',
                `gh api "repos/$GITHUB_REPOSITORY/contents/${script}?ref=$GITHUB_WORKFLOW_SHA" -H "Accept: application/vnd.github.raw+json" > "$TRUSTED_DIR/apply-patch.js"`,
              ].join("\n"),
            },
          ]
        : []),
      {
        ...apply,
        run: script
          ? `node "${trustedScript}" "${PATCH_DIR}/${PATCH_FILE}"`
          : `git apply "${PATCH_DIR}/${PATCH_FILE}"`,
      },
      identity,
      ...remaining.map((it) =>
        it.uses?.startsWith("actions/create-github-app-token")
          ? { ...it, with: { ...it.with, ...PUSH_TOKEN_PERMISSIONS } }
          : it
      ),
      {
        ...push,
        env: { ...push.env, GH_TOKEN: tokenRef },
        // The empty helper first resets any the runner has configured.
        run: push.run.replace(
          "git push ",
          "git -c credential.helper= -c credential.helper='!gh auth git-credential' push "
        ),
      },
    ],
  });
}
