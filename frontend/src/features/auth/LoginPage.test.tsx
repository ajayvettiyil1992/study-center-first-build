import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { useAuth } from "@/stores/auth";
import { useSite } from "@/stores/site";
import { ApiError } from "@/services/api";
import { LoginPage } from "./AuthPages";

// Rendered inside a query client, as in the app.
const renderPage = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><LoginPage /></MemoryRouter>
    </QueryClientProvider>,
  );

describe("LoginPage", () => {
  it("validates input client-side before calling the API", async () => {
    const login = vi.fn();
    useAuth.setState({ login });
    renderPage();
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByText("Enter a valid email")).toBeInTheDocument();
    expect(login).not.toHaveBeenCalled();
  });

  it("shows the server's error message", async () => {
    const login = vi.fn().mockRejectedValue(
      new ApiError(400, "validation_error", "Invalid input.", { non_field_errors: ["Invalid email or password."] }),
    );
    useAuth.setState({ login });
    renderPage();
    await userEvent.type(screen.getByLabelText("Email"), "a@example.test");
    await userEvent.type(screen.getByLabelText("Password"), "nope");
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Invalid email or password."));
    expect(login).toHaveBeenCalledWith("a@example.test", "nope");
  });

  it("offers Google when the platform has it, and explains a failed Google sign-in", () => {
    useSite.setState({ site: { mode: "organization", dedicated: false, organization: null, platform_domain: "localhost", google_sign_in: true,
      branding: { name: "nDash", tagline: "", hero_title: "", hero_subtitle: "", logo_url: null, primary_color: "#111111", support_email: "", support_phone: "" } } });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={["/login?google_error=cancelled"]}><LoginPage /></MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByRole("button", { name: "Continue with Google" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Google sign-in was cancelled.");
    useSite.setState({ site: null });
  });
});
