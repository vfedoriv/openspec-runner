import { relative, resolve } from "node:path";
import { safeContextPath } from "./openspec-context.js";
import { canonicalPath, containedPath, unredirectedPath } from "./platform-paths.js";

const protectedPath = /^(?:openspec\/(?:runner\.ya?ml|model-policy\.yaml|execution-profiles\.yaml|config\.ya?ml|changes(?:\/|$)|specs(?:\/|$))|\.openspec-runner(?:\/|$)|\.openspec-store(?:\/|$)|runner(?:\/|$)|harnesses(?:\/|$)|\.agents(?:\/|$)|skills(?:\/|$)|\.git(?:\/|$))/i;

/** Apply to both configured guidance and pointer edits, before reading or publishing. */
export function validatePlanningSupplementPath(path: string, projectRoot?: string): string {
  safeContextPath(path);
  // Windows aliases trailing periods/spaces; reject these nonportable spellings on every OS.
  if (path.split("/").some(part => /[. ]$/.test(part)) || protectedPath.test(path)) throw new Error("Planning supplement cannot alias protected configuration, artifacts, bundled rules or runtime evidence");
  if (projectRoot) {
    const candidate = resolve(projectRoot, path);
    if (!containedPath(projectRoot, candidate) || !unredirectedPath(candidate)) throw new Error("Planning supplement must be an unredirected project file");
    const physical = relative(canonicalPath(projectRoot), canonicalPath(candidate)).replaceAll("\\", "/");
    if (protectedPath.test(physical)) throw new Error("Planning supplement cannot alias protected configuration, artifacts, bundled rules or runtime evidence");
  }
  return path;
}
