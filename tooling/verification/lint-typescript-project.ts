import { API, type Snapshot } from "typescript/unstable/sync";

// Oxlint JS rules have no type checker. Share one lazy TypeScript session between files.
let typescript: API | undefined;
let snapshot: Snapshot | undefined;

export const projectFor = (file: string) => {
  const project = snapshot?.getDefaultProjectForFile(file);
  if (project) {
    return project;
  }
  typescript ??= new API();
  const next = typescript.updateSnapshot({ openFiles: [file] });
  snapshot?.dispose();
  snapshot = next;
  return next.getDefaultProjectForFile(file);
};
