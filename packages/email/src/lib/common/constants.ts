import { storeSettings } from "../../config/store";

export const COLORS = {
  primary: "#4CAF50",
  secondary: "#2196F3",
  accent: "#FFC107",
  text: "#333333",
  textLight: "#757575",
  background: "#F5F5F5",
  white: "#FFFFFF",
  divider: "#E0E0E0",
  success: "#4CAF50",
  error: "#F44336",
};

export const FONTS = {
  primary: "'Roboto', Arial, sans-serif",
  secondary: "'Open Sans', Helvetica, sans-serif",
};

export const FONT_SIZES = {
  xs: "12px",
  sm: "14px",
  base: "16px",
  lg: "18px",
  xl: "24px",
  xxl: "32px",
};

export const FONT_WEIGHTS = {
  normal: "400",
  medium: "500",
  bold: "700",
};

export const SPACING = {
  xs: "8px",
  sm: "16px",
  md: "24px",
  lg: "32px",
  xl: "48px",
};

export const FONT_URLS = {
  ROBOTO:
    "https://fonts.googleapis.com/css2?family=Roboto:wght@400;500;700&display=swap",
  OPEN_SANS:
    "https://fonts.googleapis.com/css2?family=Open+Sans:wght@400;600;700&display=swap",
};

export const PROJECT_NAME = storeSettings.name;

export const escapeHtml = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
