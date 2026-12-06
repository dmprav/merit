import { useState } from "react";

/** Directory search and archived filter held as an interface would hold them. */
export const useDirectoryFilters = () => {
  const [search, onSearchChange] = useState("");
  const [archived, onArchivedChange] = useState(false);
  return { search, archived, onSearchChange, onArchivedChange };
};
