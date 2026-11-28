import "@merit/test-support/ui/start-request-cookies";
import { render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { AdminAccount } from "./account";
import { AdminMessages } from "./messages";

const clerk = vi.hoisted(() => ({ user: null as unknown }));

vi.mock("@clerk/tanstack-react-start", () => ({
  useUser: () => ({ user: clerk.user, isLoaded: true }),
  useClerk: () => ({ signOut: vi.fn() }),
}));

afterEach(() => {
  clerk.user = null;
  vi.unstubAllEnvs();
  document.cookie = "merit-local-person=; Path=/; Max-Age=0";
});

describe("AdminAccount", () => {
  it.each([
    ["operator", "Merit operator"],
    ["reviewer", "Robin Ellis"],
  ])("displays the selected %s in a local workspace", (person, name) => {
    vi.stubEnv("MERIT_LOCAL_WORKSPACE", "true");
    document.cookie = `merit-local-person=${person}; Path=/`;

    render(<AdminAccount />, { wrapper: AdminMessages });
    expect(screen.getByText(name)).toBeVisible();
  });

  it.each(["constructor", "toString", "__proto__"])(
    "falls back to default local persona when cookie is malformed (%s)",
    (cookieValue) => {
      vi.stubEnv("MERIT_LOCAL_WORKSPACE", "true");
      document.cookie = `merit-local-person=${cookieValue}; Path=/`;

      render(<AdminAccount />, { wrapper: AdminMessages });
      expect(screen.getByText("Dana Reed")).toBeVisible();
    },
  );

  it("server-renders the selected local persona", () => {
    vi.stubEnv("MERIT_LOCAL_WORKSPACE", "true");
    document.cookie = "merit-local-person=reviewer; Path=/";

    const html = renderToString(
      <AdminMessages>
        <AdminAccount />
      </AdminMessages>,
    );
    expect(html).toContain("Robin Ellis");
    expect(html).not.toContain("Loading account");
  });

  it("falls back to the default local persona when the cookie is absent", () => {
    vi.stubEnv("MERIT_LOCAL_WORKSPACE", "true");

    render(<AdminAccount />, { wrapper: AdminMessages });
    expect(screen.getByText("Dana Reed")).toBeVisible();
  });

  it("names a signed-in Clerk user without a name or email 'Your account'", () => {
    vi.stubEnv("MERIT_LOCAL_WORKSPACE", "");
    vi.stubEnv("VITE_CLERK_PUBLISHABLE_KEY", "pk_test_x");
    clerk.user = { fullName: null, username: null, primaryEmailAddress: null };

    render(<AdminAccount />, { wrapper: AdminMessages });
    expect(screen.getByText("Your account")).toBeVisible();
  });

  it("renders nothing when MERIT_LOCAL_WORKSPACE and Clerk are disabled", () => {
    vi.stubEnv("MERIT_LOCAL_WORKSPACE", "");
    vi.stubEnv("VITE_CLERK_PUBLISHABLE_KEY", "");
    document.cookie = "merit-local-person=operator; Path=/";

    const { container } = render(<AdminAccount />, { wrapper: AdminMessages });
    expect(container).toBeEmptyDOMElement();
  });
});
