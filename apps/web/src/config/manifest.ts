/** What the browser shows when someone installs the store as an app. */
export const webManifest = (name: string) => ({
  name,
  short_name: name,
  id: "/marketplace",
  start_url: "/marketplace",
  scope: "/",
  display: "standalone",
  background_color: "#ffffff",
  theme_color: "#0f766e",
  icons: [192, 512].map((size) => ({
    src: `/buyer-${size}.png`,
    sizes: `${size}x${size}`,
    type: "image/png",
    purpose: "any maskable",
  })),
});
