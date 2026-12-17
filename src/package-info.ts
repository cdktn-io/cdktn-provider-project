/**
 * Copyright (c) HashiCorp, Inc.
 * SPDX-License-Identifier: MPL-2.0
 */

import { cdk } from "projen";
import { GoModuleSplitOptions } from "./scripts/go-module-groups";

export interface PackageInfo {
  npm: {
    name: string;
  };
  python: NonNullable<cdk.JsiiProjectOptions["publishToPypi"]>;
  publishToNuget: NonNullable<cdk.JsiiProjectOptions["publishToNuget"]>;
  publishToMaven: NonNullable<cdk.JsiiProjectOptions["publishToMaven"]>;
  publishToGo: cdk.JsiiProjectOptions["publishToGo"];
  goModuleSplit?: GoModuleSplitOptions;
}
