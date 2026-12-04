import "@merit/test-support/ui/start-request-cookies";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { clearDrafts } from "@merit/drafts";

import { WebMessagesProvider } from "./messages";
import { WorkspaceAccount } from "./workspace-account";

const { signOut } = vi.hoisted(() => ({ signOut: vi.fn() }));

vi.mock("@clerk/tanstack-react-start", () => ({
  useClerk: () => ({ signOut }),
  useUser: () => ({ isLoaded: true, user: { fullName: "Dana Reed" } }),
}));
vi.mock("@merit/drafts", () => ({ clearDrafts: vi.fn() }));

afterEach(() => {
  vi.unstubAllEnvs();
  document.cookie = "merit-local-person=; Path=/; Max-Age=0";
});

describe("WorkspaceAccount", () => {
  it("waits for draft cleanup before signing out", async () => {
    vi.stubEnv("MERIT_LOCAL_WORKSPACE", "");
    vi.stubEnv("VITE_CLERK_PUBLISHABLE_KEY", "configured");
    const finishCleanup = vi.fn<() => void>();
    vi.mocked(clearDrafts).mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => finishCleanup.mockImplementation(() => resolve(true))),
    );
    const user = userEvent.setup();

    render(<WorkspaceAccount />, { wrapper: WebMessagesProvider });
    await user.click(screen.getByRole("button", { name: "Dana Reed: Account menu" }));
    await user.click(screen.getByRole("menuitem", { name: "Sign out" }));

    expect(clearDrafts).toHaveBeenCalledOnce();
    expect(signOut).not.toHaveBeenCalled();
    finishCleanup();
    await waitFor(() => expect(signOut).toHaveBeenCalledExactlyOnceWith({ redirectUrl: "/" }));
  });

  it("reads the dev-only local persona cookie when MERIT_LOCAL_WORKSPACE is enabled", () => {
    vi.stubEnv("MERIT_LOCAL_WORKSPACE", "true");
    document.cookie = "merit-local-person=operator; Path=/";

    render(<WorkspaceAccount />, { wrapper: WebMessagesProvider });
    expect(screen.getByText("Merit operator")).toBeVisible();
  });

  it("falls back to default local persona when cookie is absent", () => {
    vi.stubEnv("MERIT_LOCAL_WORKSPACE", "true");

    render(<WorkspaceAccount />, { wrapper: WebMessagesProvider });
    expect(screen.getByText("Dana Reed")).toBeVisible();
  });

  it.each(["constructor", "toString", "__proto__"])(
    "falls back to default local persona when cookie is malformed (%s)",
    (cookieValue) => {
      vi.stubEnv("MERIT_LOCAL_WORKSPACE", "true");
      document.cookie = `merit-local-person=${cookieValue}; Path=/`;

      render(<WorkspaceAccount />, { wrapper: WebMessagesProvider });
      expect(screen.getByText("Dana Reed")).toBeVisible();
    },
  );

  it("does not render local persona without MERIT_LOCAL_WORKSPACE outside demo workspaces", () => {
    vi.stubEnv("MERIT_LOCAL_WORKSPACE", "");
    document.cookie = "merit-local-person=operator; Path=/";

    const { container } = render(<WorkspaceAccount />, { wrapper: WebMessagesProvider });
    expect(container).toBeEmptyDOMElement();
  });
});
