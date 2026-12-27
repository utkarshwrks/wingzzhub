import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/actions", () => ({
  signUpAction: vi.fn(async () => ({})),
  signInWithGoogleAction: vi.fn(async () => undefined),
}));

import { SignupForm } from "@/features/auth/signup-form";

describe("the referral code box on the sign-up form", () => {
  it("is optional, starts empty, and is sent with the Google button too", () => {
    const { container } = render(<SignupForm googleEnabled />);
    const box = screen.getByLabelText(/Referral code/) as HTMLInputElement;

    expect(box.value).toBe("");
    expect(box.required).toBe(false);
    expect(box.name).toBe("referralCode");

    fireEvent.change(box, { target: { value: "WINGZ10" } });
    const hidden = container.querySelector<HTMLInputElement>(
      'input[type="hidden"][name="referralCode"]',
    );
    expect(hidden?.value).toBe("WINGZ10");
  });

  it("starts with the code from a shared sign-up link and shows a problem above the form", () => {
    render(
      <SignupForm
        googleEnabled={false}
        referralCode="FRIEND25"
        message="That referral code is not valid."
      />,
    );
    expect((screen.getByLabelText(/Referral code/) as HTMLInputElement).value).toBe("FRIEND25");
    expect(screen.getByText("That referral code is not valid.")).toBeTruthy();
  });
});
