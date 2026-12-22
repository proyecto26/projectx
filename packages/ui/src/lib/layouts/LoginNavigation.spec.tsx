import { fireEvent, render } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { expect, it } from "vitest";
import { Layout } from "./Layout";

it.each([
  true,
  false,
])("leaves login navigation to the browser (buyer %s)", (buyer) => {
  const router = createMemoryRouter([
    { path: "/", element: <Layout buyer={buyer} /> },
    { path: "/login", element: "Login" },
  ]);
  const { container } = render(<RouterProvider router={router} />);
  const links = container.querySelectorAll('a[href="/login"]');
  expect(links).toHaveLength(2);
  // An identity gateway can redirect to another origin. Detect router
  // interception, then cancel the actual document navigation in jsdom.
  for (const link of links) {
    let intercepted = true;
    document.addEventListener(
      "click",
      (event) => {
        intercepted = event.defaultPrevented;
        event.preventDefault();
      },
      { once: true },
    );
    fireEvent.click(link);
    expect(intercepted).toBe(false);
  }
});
