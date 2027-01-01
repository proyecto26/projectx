import { type PropsWithChildren, useState } from "react";
import { NavLink } from "react-router";

import type { NavigationSection } from "../navigation";
import { storeSections } from "../navigation/store";

export type FooterSection = {
  title: string;
  links: {
    title: string;
    href: string;
    external?: boolean;
  }[];
};

type FooterProps = PropsWithChildren<{
  title?: string;
  supportEmail?: string;
  socialLinks?: NavigationSection["links"];
  footerSections?: FooterSection[];
}>;

export const Footer: React.FC<FooterProps> = ({
  title = "ProjectX",
  supportEmail,
  socialLinks,
  footerSections = storeSections(),
}) => {
  const [currentYear] = useState(() => new Date().getFullYear());

  return (
    <footer className="bg-(--surface)">
      <div className="container mx-auto px-6 pt-12 pb-8 lg:px-8">
        <div className="grid grid-cols-2 gap-8 md:grid-cols-3">
          {footerSections.map((section) => (
            <div key={section.title}>
              <h3 className="font-semibold text-(--foreground) text-sm uppercase tracking-wider">
                {section.title}
              </h3>
              <ul className="mt-4 space-y-3">
                {section.links.map((link) => (
                  <li key={link.title}>
                    {link.external ? (
                      <a
                        href={link.href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-(--muted-foreground) text-sm transition-colors duration-150 hover:text-(--foreground)"
                      >
                        {link.title}
                      </a>
                    ) : (
                      <NavLink
                        to={link.href}
                        reloadDocument={link.href === "/login"}
                        discover={link.href === "/login" ? "none" : "render"}
                        className="text-(--muted-foreground) text-sm transition-colors duration-150 hover:text-(--foreground)"
                      >
                        {link.title}
                      </NavLink>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>

        {/* Divider */}
        <div className="my-8 border-(--border) border-t" />

        {/* Bottom section — copyright left, social icons right */}
        <div className="flex flex-col items-center justify-between gap-4 sm:flex-row">
          <p className="wrap-anywhere text-(--muted-foreground) text-sm">
            &copy; {currentYear} {title}. All rights reserved.
          </p>

          {(supportEmail || !!socialLinks?.length) && (
            <div className="flex items-center gap-5">
              {supportEmail && (
                <a
                  className="text-sm underline underline-offset-4"
                  href={`mailto:${supportEmail}`}
                >
                  Contact support
                </a>
              )}
              {socialLinks?.map((item) => (
                <a
                  key={item.title}
                  href={item.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={item.title}
                  className="text-(--muted-foreground) transition-colors duration-150 hover:text-(--foreground)"
                >
                  {item.icon && (
                    <item.icon className="h-5 w-5" aria-hidden="true" />
                  )}
                </a>
              ))}
            </div>
          )}
        </div>
      </div>
    </footer>
  );
};

export default Footer;
