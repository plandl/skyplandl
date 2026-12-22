// Makes the Electron version an app to double-click, in release/. On a Mac without a Developer ID it is signed for this computer only
// ("ad hoc"): it runs here, and macOS refuses it elsewhere until it is signed and notarised (docs/release.md).

import { rmSync } from "node:fs";
import { packager } from "@electron/packager";

rmSync("release", { recursive: true, force: true });
const [path] = await packager({
  dir: ".",
  out: "release",
  overwrite: true,
  name: "SkyPlanDL",
  appBundleId: "org.plandl.skyplandl.electron",
  appCategoryType: "public.app-category.graphics-design",
  icon: "build/icon",
  // The bundles in dist/ hold everything but the module that opens the keychain.
  prune: true,
  ignore: (file) => file !== "" && !/^\/(package\.json|LICENSE|dist|node_modules($|\/(@napi-rs|electron$|electron\/)))/.test(file),
  extendInfo: {
    NSMicrophoneUsageDescription: "SkyPlanDL listens while you describe your floor plan.",
    CFBundleDocumentTypes: [{ CFBundleTypeName: "PlanDL plan", CFBundleTypeRole: "Editor", LSHandlerRank: "Alternate", CFBundleTypeExtensions: ["json"] }]
  },
  ...(process.platform === "darwin" ? { osxSign: { identity: "-", identityValidation: false, preAutoEntitlements: false, optionsForFile: () => ({ hardenedRuntime: false }) } } : {})
});
console.log(path);
