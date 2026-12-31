import type { NavigationSection } from "./Navigation";

export function accountLinks(isAdmin = false) {
  return [
    { href: "/profile", title: "Your profile" },
    { href: "/orders", title: "Your orders" },
    ...(isAdmin ? [{ href: "/admin", title: "Admin dashboard" }] : []),
  ];
}

export function storeSections(
  signedIn = false,
  isAdmin = false,
): NavigationSection[] {
  return [
    {
      title: "Shop",
      links: [{ title: "Marketplace", href: "/marketplace" }],
    },
    {
      title: "Account",
      links: signedIn
        ? accountLinks(isAdmin)
        : [{ href: "/login", title: "Log in to your account" }],
    },
    {
      title: "Legal",
      links: [
        { title: "Privacy Policy", href: "/privacy" },
        { title: "Terms of Service", href: "/terms" },
        { title: "Credits", href: "/credits" },
      ],
    },
  ];
}
