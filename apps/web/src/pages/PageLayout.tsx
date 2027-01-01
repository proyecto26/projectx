import { Layout, type LayoutProps } from "@projectx/ui";
import { createContext, useContext } from "react";
import { useRouteLoaderData } from "react-router";
import { useAdminAccess } from "@/hooks/useAdminAccess";
import { useAuth } from "@/providers";
import type { loader } from "@/root";

const InsidePageLayout = createContext(false);

export function PageLayout({ children, ...props }: Omit<LayoutProps, "buyer">) {
  const { user, isAuthenticated } = useAuth();
  const root = useRouteLoaderData<typeof loader>("root");
  const isAdmin = useAdminAccess(
    root?.isAuthenticated ? root.user?.email : undefined,
  );
  // A page rendered inside a route layout already has navigation and a footer.
  if (useContext(InsidePageLayout)) return <>{children}</>;

  return (
    <InsidePageLayout value={true}>
      <Layout
        buyer
        title={root?.store.name}
        logoImgSrc={root?.store.logoPath}
        supportEmail={root?.store.supportEmail}
        social={root?.store.social}
        isAdmin={isAdmin}
        isAuthenticated={isAuthenticated}
        email={user?.email}
        {...props}
      >
        {children}
      </Layout>
    </InsidePageLayout>
  );
}

export default PageLayout;
