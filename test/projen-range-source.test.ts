/**
 * Copyright (c) HashiCorp, Inc.
 * SPDX-License-Identifier: MPL-2.0
 */

import { synthSnapshot } from "./util/synth";
import { getProject } from "./util/test-project";

// This file exists to make the two candidate sources disagree.
//
// `defaultProjenVersion()` used to read `require("projen/package.json")`, which
// resolves in the *consumer* at synth time, so the fleet's ceiling tracked
// whatever projen each provider repo had installed. It now reads this package's
// own declared peer floor. In the main suite those two are deliberately equal --
// projen pins the dev copy to the peer range floor for JSII6 -- so a range test
// there passes either way and the regression stays invisible.
//
// Mocking projen's version breaks the tie. ts-jest hoists this above the imports,
// so projen and src/index both load with it in place.
jest.mock("projen/package.json", () => ({
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  ...jest.requireActual("projen/package.json"),
  version: "0.199.99",
}));

test("the generated projen range ignores the projen the synth runs under", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  expect(require("projen/package.json").version).toBe("0.199.99");

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const own = require("../package.json");
  const declared: string = own.peerDependencies.projen;
  const floor = /^>=(\d+)\.(\d+)\.(\d+) </.exec(declared)!;
  const [, major, minor, patch] = floor;

  const snapshot = synthSnapshot(getProject());
  const range: string = JSON.parse(snapshot["package.json"]).devDependencies
    .projen;

  expect(range).toBe(
    `>=${major}.${minor}.0 <${major}.${minor}.${Number(patch) + 1}`
  );

  // Spelled out so a failure names the regression rather than just a mismatch:
  // these are what the two former implementations emit from the mocked version.
  expect(range).not.toBe(">=0.199.0 <0.200.0"); // the <minor+1> bound, pre-#81
  expect(range).not.toBe(">=0.199.0 <0.199.100"); // <patch+1> off the consumer's projen
});
