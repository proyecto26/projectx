import { Layout, type LayoutProps } from "@projectx/ui";
import { createContext, useContext } from "react";

import { useAuth } from "@/providers";

const InsidePageLayout = createContext(false);

export function PageLayout({ children, ...props }: Omit<LayoutProps, "buyer">) {
  const { user, isAuthenticated } = useAuth();
  // A page rendered inside a route layout already has navigation and a footer.
  if (useContext(InsidePageLayout)) return <>{children}</>;

  return (
    <InsidePageLayout value={true}>
      <Layout
        buyer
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
