import { API, type Snapshot } from "typescript/unstable/sync";

// Start the compiler before Oxlint reserves its per-worker AST buffers. A later spawn can fail on Linux.
const typescript = new API();
let snapshot: Snapshot | undefined;
let openFile: string | undefined;

export const projectFor = (file: string) => {
  const project = snapshot?.getDefaultProjectForFile(file);
  if (project) {
    return project;
  }
  const next = typescript.updateSnapshot({
    openFiles: [file],
    closeFiles: openFile ? [openFile] : [],
  });
  snapshot?.dispose();
  snapshot = next;
  openFile = file;
  return next.getDefaultProjectForFile(file);
};
