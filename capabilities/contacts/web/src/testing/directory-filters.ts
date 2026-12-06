import { useState } from "react";

/** Directory search and archived filter held as an interface would hold them, trimmed. */
export const useDirectoryFilters = (initial: { search?: string; archived?: boolean } = {}) => {
  const [search, setSearch] = useState(initial.search ?? "");
  const [archived, setArchived] = useState(initial.archived ?? false);
  return {
    search,
    archived,
    onSearchChange: (value: string) => setSearch(value.trim()),
    onArchivedChange: setArchived,
  };
};
