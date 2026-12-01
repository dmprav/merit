import { publicIdSchema } from "@merit/db/identifiers";

export type ApplicationsSearch = {
  round?: string;
  sort?: "application" | "applicant" | "round" | "intake";
  direction?: "ascending" | "descending";
};

export const applicationsSearch = (search: Record<string, unknown>): ApplicationsSearch => ({
  round: publicIdSchema.safeParse(search.round).success ? String(search.round) : undefined,
  sort:
    search.sort === "application" ||
    search.sort === "applicant" ||
    search.sort === "round" ||
    search.sort === "intake"
      ? search.sort
      : undefined,
  direction: search.direction === "descending" ? "descending" : undefined,
});

// The sorting the URL asks for; the route component and loader both read it so they request one list.
export const applicationsListSorting = (search: ApplicationsSearch) =>
  search.sort ? { columnId: search.sort, direction: search.direction ?? "ascending" } : null;

export const workspaceApplicationsLocation = (
  workspaceSlug: string,
  search: ApplicationsSearch = {},
) => ({
  to: "/app/$workspaceSlug/applications" as const,
  params: { workspaceSlug },
  search,
});
