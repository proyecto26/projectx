import { Layout, type LayoutProps } from "@projectx/ui";
import type React from "react";
import { useMatch } from "react-router";

import { useAuth } from "@/providers";

type PageLayoutProps = LayoutProps;

export const PageLayout: React.FC<PageLayoutProps> = ({
  children,
  buyer,
  ...props
}) => {
  const { user, isAuthenticated } = useAuth();
  const administration = useMatch("/admin/*");
  const checkout = useMatch("/checkout/:referenceId");
  const order = useMatch("/order/:orderId/*");
  const history = useMatch("/orders");
  return (
    <Layout
      buyer={Boolean(buyer || administration || checkout || order || history)}
      isAuthenticated={isAuthenticated}
      email={user?.email}
      {...props}
    >
      {children}
    </Layout>
  );
};

export default PageLayout;
