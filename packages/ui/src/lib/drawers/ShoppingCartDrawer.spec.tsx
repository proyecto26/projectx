import { act, fireEvent, renderHook, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { CartProvider, useCart } from "react-use-cart";
import { expect, it, vi } from "vitest";
import { ShoppingCartDrawer } from "./ShoppingCartDrawer";

vi.unmock("react-use-cart");

it("announces the same unit count as the cart badge as quantities change", () => {
  const { result } = renderHook(useCart, {
    wrapper: ({ children }) => (
      <MemoryRouter>
        <CartProvider>
          {children}
          <ShoppingCartDrawer />
        </CartProvider>
      </MemoryRouter>
    ),
  });
  act(() =>
    result.current.setItems([
      { id: "ball", name: "Golf ball", price: 18, quantity: 1 },
      { id: "tee", name: "Tee", price: 3, quantity: 1 },
    ]),
  );
  const click = (name: string) =>
    fireEvent.click(screen.getByRole("button", { name }));
  const badge = screen.getByRole("button", { name: "Open shopping cart" });
  fireEvent.click(badge);
  const status = screen.getByRole("status");
  expect(status.getAttribute("aria-live")).toBe("polite");
  expect(badge.textContent).toBe("2");
  expect(status.textContent).toBe("2 items, subtotal $21.00");
  expect(screen.getByText("$21.00")).toBeTruthy();

  click("Remove Tee");
  click("Increase Golf ball");
  expect(badge.textContent).toBe("2");
  expect(status.textContent).toBe("2 items, subtotal $36.00");
  expect(screen.getByText("$36.00")).toBeTruthy();

  click("Decrease Golf ball");
  expect(badge.textContent).toBe("1");
  expect(status.textContent).toBe("1 item, subtotal $18.00");

  click("Remove Golf ball");
  expect(badge.textContent).toBe("");
  expect(status.textContent).toBe("Your cart is empty");
  expect(screen.queryByText("Subtotal")).toBeNull();
});
