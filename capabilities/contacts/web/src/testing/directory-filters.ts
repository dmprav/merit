import { useState } from "react";

/** Directory search and archived filter held as an interface would hold them. */
export const useDirectoryFilters = (initial: { search?: string; archived?: boolean } = {}) => {
  const [search, onSearchChange] = useState(initial.search ?? "");
  const [archived, onArchivedChange] = useState(initial.archived ?? false);
  return { search, archived, onSearchChange, onArchivedChange };
};
