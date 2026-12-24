import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { BuyerAction } from "./BuyerAction";

it("locks a pending purchase and announces success", async () => {
  let finish = () => {};
  const add = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  render(<BuyerAction name="Drill" compact onAdd={add} />);
  const button = screen.getByRole("button", { name: /Add to cart/ });
  fireEvent.click(button);
  fireEvent.click(button);
  expect(add).toHaveBeenCalledTimes(1);
  finish();
  expect(await screen.findByText("Drill added to cart")).toBeTruthy();
});
it("offers retry after an error and blocks unavailable products", async () => {
  const add = vi.fn().mockRejectedValue(new Error());
  const { rerender } = render(<BuyerAction name="Cup" onAdd={add} />);
  fireEvent.click(screen.getByText("Add to cart"));
  expect(await screen.findByText("Try again")).toBeTruthy();
  rerender(<BuyerAction name="Cup" onAdd={add} unavailable />);
  fireEvent.click(screen.getByText("Unavailable"));
  expect(add).toHaveBeenCalledTimes(1);
});

it("ignores rapid quick-add taps until the confirmation clears", async () => {
  vi.useFakeTimers();
  try {
    const add = vi.fn();
    render(<BuyerAction name="Pen" compact onAdd={add} />);
    const button = screen.getByRole("button", { name: /Add to cart/ });
    await act(async () => {
      fireEvent.click(button);
    });
    fireEvent.click(button);
    expect(add).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Added")).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(1800);
    });
    await act(async () => {
      fireEvent.click(button);
    });
    expect(add).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it("confirms the submitted quantity even when the picker resets", async () => {
  const add = vi.fn();
  const { rerender } = render(
    <BuyerAction name="Cup" quantity={3} onAdd={add} />,
  );
  const button = screen.getByRole("button", { name: "Add to cart" });
  fireEvent.click(button);
  rerender(<BuyerAction name="Cup" quantity={1} onAdd={add} />);
  expect(await screen.findByText("3 added to cart")).toBeTruthy();
  fireEvent.click(button);
  expect(add).toHaveBeenCalledTimes(1);
});
