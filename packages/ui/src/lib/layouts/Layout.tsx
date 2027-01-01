import { motion, useReducedMotion } from "framer-motion";
import type React from "react";
import type { PropsWithChildren } from "react";
import { classnames } from "../../utils";
import Footer from "../footer/Footer";
import { BuyerHeader } from "../header/BuyerHeader";
import Header from "../header/Header";
import FacebookIcon from "../icons/Facebook";
import GitHubIcon from "../icons/GitHub";
import InstagramIcon from "../icons/Instagram";
import type { NavigationSection } from "../navigation";
import { storeSections } from "../navigation/store";

const icons = {
  Facebook: FacebookIcon,
  Instagram: InstagramIcon,
  GitHub: GitHubIcon,
};

export type LayoutProps = PropsWithChildren<{
  buyer?: boolean;
  title?: string;
  className?: string;
  containerClassName?: string;
  isAuthenticated?: boolean;
  email?: string;
  isAdmin?: boolean;
  logoImgSrc?: string;
  supportEmail?: string;
  social?: Partial<Record<keyof typeof icons, string>>;
}>;

export const Layout: React.FC<LayoutProps> = ({
  buyer,
  children,
  title = "ProjectX",
  isAdmin,
  logoImgSrc,
  supportEmail,
  social,
  className,
  containerClassName,
  isAuthenticated,
  email,
}) => {
  const reduce = useReducedMotion();
  const sections = storeSections(isAuthenticated, isAdmin);
  const socialLinks: NavigationSection["links"] = [];
  for (const platform of Object.keys(icons) as (keyof typeof icons)[]) {
    const href = social?.[platform];
    if (href)
      socialLinks.push({
        href,
        title: `${title} on ${platform}`,
        icon: icons[platform],
      });
  }
  return (
    <motion.section
      className={classnames(
        "flex min-h-screen flex-col bg-base-100 text-base-content",
        buyer && "buyer",
        className,
      )}
      initial={buyer || reduce ? false : { opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.5 }}
    >
      {buyer ? (
        <BuyerHeader
          signedIn={isAuthenticated}
          isAdmin={isAdmin}
          title={title}
          logoImgSrc={logoImgSrc}
        />
      ) : (
        <Header
          title={title}
          sections={sections}
          desktopLinks={sections[0]?.links}
          isAdmin={isAdmin}
          logoImgSrc={logoImgSrc ?? "/logo.svg"}
          isAuthenticated={isAuthenticated}
          email={email}
        />
      )}
      <main
        className={classnames(
          buyer
            ? "mx-auto w-full max-w-[1280px] flex-grow px-4 py-4"
            : "container mx-auto flex-grow px-4 py-8",
          containerClassName,
        )}
      >
        {children}
      </main>
      <Footer
        title={title}
        supportEmail={supportEmail}
        socialLinks={socialLinks}
        footerSections={sections}
      />
    </motion.section>
  );
};

export default Layout;
